/** Runs isolated from user-site packages. The worker gets snapshot bytes on stdin and never receives a filesystem path. */
export const libraryDecoderScript = String.raw`
import base64, io, json, os, posixpath, re, stat, sys, zipfile
import xml.etree.ElementTree as ET
from html.parser import HTMLParser

MB = 1024 * 1024
SUPPORTED = {'.md','.markdown','.txt','.html','.htm','.docx','.xlsx','.pdf','.png','.jpg','.jpeg','.webp','.gif','.bmp','.avif'}
MEDIA = {'.png','.jpg','.jpeg','.webp','.gif','.bmp','.avif'}
def require(ok, message):
    if not ok: raise ValueError(message)
def suffix(name): return posixpath.splitext(name)[1].lower()
def encoded(data): return base64.b64encode(data).decode('ascii')
def simple(tag): return tag.rsplit('}',1)[-1]
def checked_zip(data):
    archive = zipfile.ZipFile(io.BytesIO(data))
    infos = archive.infolist()
    require(len(infos) <= 512, '压缩包超过 512 项')
    require(sum(i.file_size for i in infos) <= 16 * MB, '压缩包展开超过 16 MiB')
    seen = set()
    for i in infos:
        name = i.orig_filename.rstrip('/')
        parts = name.split('/')
        require(name and len(name) <= 2048 and all(part and part not in ('.','..') and
          not re.search(r'[\\:*?"<>|\x00-\x1f]|[. ]$',part) and not re.match(r'^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)',part,re.I)
          for part in parts),'压缩包包含不安全路径')
        require(name.casefold() not in seen, '压缩包包含重名条目')
        seen.add(name.casefold())
        mode = (i.external_attr >> 16) & 0xffff
        require(stat.S_IFMT(mode) in (0,stat.S_IFREG,stat.S_IFDIR), '压缩包包含链接或特殊文件')
        require(not i.flag_bits & 1, '暂不支持加密压缩包')
        require(i.file_size <= 8 * MB, '压缩包内单项超过 8 MiB')
        require(i.compress_type in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED), '不支持此压缩方法')
    return archive
def xml(z, name):
    data = z.read(name)
    require(not re.search(br'<!\s*(?:DOCTYPE|ENTITY)',data.replace(b'\0',b''),re.I),'XML 不允许 DTD 或实体声明')
    return ET.fromstring(data)
def relations(z, part):
    name = posixpath.join(posixpath.dirname(part),'_rels',posixpath.basename(part)+'.rels')
    if name not in z.namelist(): return {}
    result = {}
    for r in xml(z,name):
        dest = r.get('Target','')
        if not dest or r.get('TargetMode') == 'External' or '\\' in dest or ':' in dest: continue
        target = posixpath.normpath(dest.lstrip('/') if dest.startswith('/') else posixpath.join(posixpath.dirname(part), dest))
        if not target.startswith('../') and target in z.namelist(): result[r.get('Id')] = target
    return result
def media(z, names):
    names = list(dict.fromkeys(n for n in names if n and suffix(n) in MEDIA))
    require(len(names) <= 256 and sum(z.getinfo(n).file_size for n in names) <= 8*MB, '文档插图超过导入上限')
    return [{'name':n,'data':encoded(z.read(n))} for n in names]
def document(z):
    part='word/document.xml'; root=xml(z,part); rel=relations(z,part)
    paras=[]; images=[]
    for p in root.iter():
        if simple(p.tag)!='p': continue
        para=[]
        for node in p.iter():
            tag=simple(node.tag)
            if tag=='t': para.append(node.text or '')
            elif tag=='tab': para.append('\t')
            elif tag=='br': para.append('\n')
            elif tag in ('blip','imagedata'):
                ident=next((v for k,v in node.attrib.items() if simple(k) in ('embed','id')),None)
                target=rel.get(ident)
                if target and suffix(target) in MEDIA:
                    images.append(target); para.append(' ![文档插图]('+target+') ')
        if para: paras.append(''.join(para).strip())
    return '\n\n'.join(paras),media(z,images)
def workbook(z):
    part='xl/workbook.xml'; book=xml(z,part); rel=relations(z,part)
    shared=[]
    if 'xl/sharedStrings.xml' in z.namelist():
        shared=[''.join(n.text or '' for n in item.iter() if simple(n.tag)=='t') for item in xml(z,'xl/sharedStrings.xml')]
    lines=[]; images=[]; count=0; size=0
    for sheet in (s for s in book.iter() if simple(s.tag)=='sheet'):
        rid=next((v for k,v in sheet.attrib.items() if simple(k)=='id'),None)
        page=rel.get(rid)
        if not page: continue
        lines.append('## '+sheet.get('name','工作表'))
        table=xml(z,page)
        for row in (r for r in table.iter() if simple(r.tag)=='row'):
            cells=[]
            for c in row:
                if simple(c.tag)!='c': continue
                value=next((n.text or '' for n in c if simple(n.tag)=='v'),'')
                formula=next((n.text or '' for n in c if simple(n.tag)=='f'),'')
                if c.get('t')=='s': value=shared[int(value)]
                if c.get('t')=='inlineStr': value=''.join(n.text or '' for n in c.iter() if simple(n.tag)=='t')
                if formula: value='='+formula+(' → '+value if value else '')
                if value:
                    cells.append(c.get('r','')+' '+value); count+=1; size+=len(value)
                    require(count<=40000 and size<=2*MB,'工作簿内容超过导入上限')
            if cells: lines.append('\t'.join(cells))
        for drawing in relations(z,page).values():
            if drawing.startswith('xl/drawings/') and suffix(drawing)=='.xml':
                for picture in relations(z,drawing).values():
                    if suffix(picture) in MEDIA:
                        images.append(picture); lines.append('![表格插图]('+picture+')')
    return '\n'.join(lines),media(z,images)
class Page(HTMLParser):
    def __init__(self, mark_images=False):
        super().__init__(convert_charrefs=True); self.skip=0;self.title=0;self.titleparts=[];self.parts=[];self.refs=[]
        self.mark_images=mark_images; self.metadata={}; self.field=None; self.field_tags=[]
    def handle_starttag(self,tag,attrs):
        if tag in ('script','style','template','noscript','svg','iframe','object'):self.skip+=1
        if self.skip:return
        a=dict(attrs)
        fields={'activity-name':'og:title','js_name':'publisher','publish_time':'published_at'}
        field=fields.get(a.get('id'))
        if field:
            self.field=field; self.field_tags=[tag]; self.metadata[field]=''
        elif self.field and tag not in ('br','img','meta','link','input','hr','source','wbr'):
            self.field_tags.append(tag)
        if tag in ('meta','link'):
            a=dict(attrs); key=a.get('property') or a.get('name')
            if tag=='meta' and key in ('og:title','og:url','og:article:author','article:published_time'):
                self.metadata[key]=(a.get('content') or '')[:2048]
            if tag=='link' and a.get('rel')=='canonical':self.metadata['canonical']=(a.get('href') or '')[:2048]
        if tag=='title':self.title+=1
        if tag in ('li','p','div','section','h1','h2','h3','br','tr'):self.parts.append('\n')
        if tag=='img':
            a=dict(attrs); ref=a.get('src') or a.get('data-src')
            if ref:
                require(len(self.refs)<256,'单篇图片引用超过 256 个');self.refs.append(ref)
                if self.mark_images:self.parts.append('\0'+str(len(self.refs)-1)+'\0')
                else:self.parts.append('[插图'+('：'+a.get('alt') if a.get('alt') else '')+']')
    def handle_endtag(self,tag):
        if tag in ('script','style','template','noscript','svg','iframe','object'):self.skip=max(0,self.skip-1);return
        if self.skip:return
        if self.field and self.field_tags and tag==self.field_tags[-1]:
            self.field_tags.pop()
            if not self.field_tags:self.field=None
        if tag=='title':self.title=max(0,self.title-1)
        if tag in ('p','div','section','li','h1','h2','h3','tr'):self.parts.append('\n')
        if tag in ('td','th'):self.parts.append('\t')
    def handle_data(self,data):
        if self.skip:return
        if self.field:self.metadata[self.field]=(self.metadata[self.field]+data)[:2048]
        (self.titleparts if self.title else self.parts).append(data)
def pdf(data):
    require(data.startswith(b'%PDF-'),'PDF 文件签名无效')
    try: import pypdf, pypdf.filters as filters
    except ImportError: raise ValueError('PDF 提取需要安装 pypdf 的 Python 环境')
    for name in ('ZLIB_MAX_OUTPUT_LENGTH','LZW_MAX_OUTPUT_LENGTH','RUN_LENGTH_MAX_OUTPUT_LENGTH','MAX_ARRAY_BASED_STREAM_OUTPUT_LENGTH'):
        if hasattr(filters,name):setattr(filters,name,16*MB)
    reader=pypdf.PdfReader(io.BytesIO(data),strict=True)
    require(not reader.is_encrypted,'暂不支持加密 PDF')
    require(len(reader.pages)<=300,'PDF 超过 300 页')
    lines=[];images=[];size=0;image_bytes=0
    for index,page in enumerate(reader.pages):
        content=(page.extract_text() or '').strip()
        assets=[]
        resources=page.get('/Resources',{})
        if hasattr(resources,'get_object'):resources=resources.get_object()
        objects=resources.get('/XObject',{})
        if hasattr(objects,'get_object'):objects=objects.get_object()
        for reference in objects.values():
            obj=reference.get_object()
            if obj.get('/Subtype')!='/Image' or obj.get('/F') or obj.get('/SMask'):continue
            width=int(obj.get('/Width',0));height=int(obj.get('/Height',0))
            if min(width,height)<1 or width*height>12_000_000:continue
            codecs=obj.get('/Filter',[])
            if not isinstance(codecs,list):codecs=[codecs]
            if any(f not in ('/FlateDecode','/DCTDecode','/ASCII85Decode','/ASCIIHexDecode') for f in codecs):continue
            if '/DCTDecode' in codecs:
                bitmap=obj.get_data(); ext='.jpg'
                if not bitmap.startswith(b'\xff\xd8\xff'):continue
            else:
                mode={'/DeviceRGB':'RGB','/DeviceGray':'L','/DeviceCMYK':'CMYK'}.get(obj.get('/ColorSpace'))
                if not mode or obj.get('/BitsPerComponent')!=8:continue
                try: from PIL import Image
                except ImportError:continue
                pixels=obj.get_data()
                if len(pixels)!=width*height*len(mode):continue
                pic=Image.frombytes(mode,(width,height),pixels)
                if mode=='CMYK':pic=pic.convert('RGB')
                out=io.BytesIO();pic.save(out,'PNG');bitmap=out.getvalue();ext='.png'
            image_bytes+=len(bitmap);require(len(images)<256 and image_bytes<=8*MB,'文档插图超过导入上限')
            name='page-'+str(index+1)+'-image-'+str(len(assets)+1)+ext
            images.append({'name':name,'data':encoded(bitmap)});assets.append('![PDF 插图]('+name+')')
        content='\n'.join([content]+assets).strip()
        if content:
            size+=len(content.encode('utf-8'));require(size<=2*MB,'PDF 正文超过 2 MiB')
            lines.append('## 第 '+str(index+1)+' 页\n\n'+content)
    require(lines,'PDF 未发现可选取文字或可读取的内嵌图，请提供 OCR 后的文本层')
    return '\n\n'.join(lines),images
def raster(data, thumbnail=False):
    try: from PIL import Image
    except ImportError: raise ValueError('图片解码需要安装 Pillow 的 Python 环境')
    formats={'PNG':'image/png','JPEG':'image/jpeg','WEBP':'image/webp','GIF':'image/gif','BMP':'image/bmp','AVIF':'image/avif'}
    Image.MAX_IMAGE_PIXELS=16_000_000
    with Image.open(io.BytesIO(data),formats=list(formats)) as image:
        fmt=image.format
        require(image.width*image.height<=Image.MAX_IMAGE_PIXELS,'图片像素超过解码上限')
        if fmt=='PNG': require(data.endswith(b'\x00\x00\x00\x00IEND\xaeB\x60\x82'),'图片 PNG 结尾无效')
        if fmt=='JPEG': require(data.endswith(b'\xff\xd9'),'图片 JPEG 结尾无效')
        if fmt=='WEBP': require(int.from_bytes(data[4:8],'little')==len(data)-8,'图片 WebP 长度无效')
        if fmt=='GIF': require(data.endswith(b';'),'图片 GIF 结尾无效')
        if fmt=='BMP': require(int.from_bytes(data[2:6],'little')==len(data),'图片 BMP 长度无效')
        image.verify()
    with Image.open(io.BytesIO(data),formats=[fmt]) as image:
        total=0
        for frame in range(257):
            try: image.seek(frame)
            except EOFError: break
            total+=image.width*image.height
            require(frame<256 and total<=64_000_000,'图片帧数或总像素超过解码上限')
            image.load()
        width,height=image.size
        result=dict(mime=formats[fmt],width=width,height=height)
        if thumbnail:
            image.seek(0)
            image.thumbnail((128,128))
            out=io.BytesIO()
            image.convert('RGBA').save(out,format='PNG')
            result['thumbnail']=encoded(out.getvalue())
    return result
def publish_image(data, kind):
    info=raster(data)
    from PIL import Image, ImageOps
    limit=800*1024
    with Image.open(io.BytesIO(data)) as raw:
        image=ImageOps.exif_transpose(raw)
        wide=kind.startswith('wechat-wide:')
        if (not wide or image.size==(900,383)) and image.size==raw.size and raw.getexif().get(274,1)==1 and getattr(raw,'n_frames',1)==1 and info['mime'] in ('image/jpeg','image/png') and len(data)<=limit:
            return dict(**info,base64=encoded(data),sourceWidth=raw.width,sourceHeight=raw.height)
        image=image.convert('RGBA')
        if wide:
            _,x,y=kind.split(':')
            image=ImageOps.fit(image,(900,383),Image.Resampling.LANCZOS,centering=(float(x)/100,float(y)/100))
        if wide or image.width*image.height<=2_000_000:
            out=io.BytesIO()
            image.save(out,format='PNG')
            if out.tell()<=limit:
                return dict(mime='image/png',base64=encoded(out.getvalue()),width=image.width,height=image.height,sourceWidth=raw.width,sourceHeight=raw.height)
        canvas=Image.new('RGB',image.size,'white')
        canvas.paste(image,mask=image.getchannel('A'))
        while True:
            for quality in (90,80,68,55):
                out=io.BytesIO()
                canvas.save(out,format='JPEG',quality=quality,optimize=True)
                if out.tell()<=limit:
                    return dict(mime='image/jpeg',base64=encoded(out.getvalue()),width=canvas.width,height=canvas.height,sourceWidth=raw.width,sourceHeight=raw.height)
            require(not wide,'图片无法在目标尺寸内适配微信')
            canvas=canvas.resize((max(1,canvas.width*3//4),max(1,canvas.height*3//4)),Image.Resampling.LANCZOS)

def main():
    kind=sys.argv[1]; data=sys.stdin.buffer.read(8*MB+1)
    require(len(data)<=8*MB,'单个文档超过 8 MiB')
    text='';images=[];refs=[];title=''
    if kind=='wechat-body' or kind.startswith('wechat-wide:'): return publish_image(data,kind)
    if kind.startswith('cover-'):
        from PIL import Image,ImageOps
        fmt,x,y=kind.split(':')
        raster(data)
        with Image.open(io.BytesIO(data)) as original:
            oriented=ImageOps.exif_transpose(original).convert('RGBA')
            target=(900,383) if fmt=='cover-wide' else (500,500)
            cropped=ImageOps.fit(oriented,target,Image.Resampling.LANCZOS,centering=(float(x)/100,float(y)/100))
            out=io.BytesIO();cropped.save(out,format='PNG')
            return dict(mime='image/png',base64=encoded(out.getvalue()))
    if kind in ('raster','thumbnail'):
        try: return raster(data,kind=='thumbnail')
        except ValueError: raise
        except Exception: raise ValueError('图片内容损坏或格式不受支持')
    if kind=='pdf':text,images=pdf(data)
    elif kind in ('html','html-source'):
        p=Page(kind=='html-source');p.feed(data.decode('utf-8'));p.close();refs=p.refs;title=''.join(p.titleparts).strip()
        text='\n'.join(line.strip() for line in ''.join(p.parts).splitlines() if line.strip())
    else:
        with checked_zip(data) as z:
            if kind=='zip':
                return {'entries':[{'name':i.filename,'data':encoded(z.read(i)) if suffix(i.filename) in SUPPORTED else None} for i in z.infolist() if not i.is_dir()]}
            if kind=='docx':text,images=document(z)
            elif kind=='xlsx':text,images=workbook(z)
    require(text.strip() or images or refs,'没有可导入的正文或图片')
    require(len(text.encode('utf-8'))<=2*MB,'提取正文超过 2 MiB')
    return dict(text=text,images=images,refs=refs,title=title[:256],metadata=p.metadata if kind in ('html','html-source') else {})
try: result=main()
except ValueError as e:
    message=str(e)
    result={'error':message if len(message)<=75 and re.match(r'^(?:单|文档|图片|压缩包|工作簿|XML|不支持|暂不支持|PDF|提取|没有)',message) else '文件内容损坏或无法解码'}
except Exception: result={'error':'文档结构损坏或格式不受支持'}
sys.stdout.buffer.write(json.dumps(result,ensure_ascii=False).encode('utf-8'))
`;
