import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { createImagesGenerator } from '@/host/images';
import { SettingsRecordSchema } from '@/host/domain';
import * as worker from '@/host/library-decoder';
import { checkImageDecoder, remoteImage } from '@/host/providers/image-response';
import { createYouchuangProvider } from '@/host/providers/youchuang';
import { runImageFallback } from '@/host/providers/registry';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC';
const bytes = Buffer.from(png, 'base64');
const response = () => new Response(new Uint8Array(bytes), {headers:{'content-type':'image/png'}});
const req = {prompt:'synthetic',size:'1024x1024' as const,n:1};
const config = {apiKey:'fixture'};
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

it('checks the actual Python worker offline and does not send a paid request on startup failure', async () => {
  await checkImageDecoder();
  vi.stubEnv('DSH_STUDIO_PYTHON', path.resolve('nonexistent-image-decoder','python.exe'));
  const fetchImpl = vi.fn<typeof fetch>();
  const persist = vi.fn();
  const generator = createImagesGenerator({
    getSettings: () => SettingsRecordSchema.parse({imageProviders:[{providerId:'youchuang',credentialRef:'fixture'}]}),
    resolveCredential: async () => 'fixture', fetchImpl, now: () => new Date(), persist,
  });
  for (const kind of ['body','cover'] as const) {
    await expect(generator.generateSingle({articleId:'fixture',kind,prompt:'test',providerId:'youchuang'}))
      .rejects.toMatchObject({code:'image-local-decoder',message:expect.stringMatching(/Python.*未发送生图请求/)});
  }
  expect(fetchImpl).not.toHaveBeenCalled();
  expect(persist).not.toHaveBeenCalled();
});

it('recovers a local timeout using the original bytes without redownloading or regenerating', async () => {
  const send = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({data:[{
    original_url:'https://cdn.example.org/original',url:'https://cdn.example.org/preview',
  }]})).mockResolvedValueOnce(response());
  const decode = vi.spyOn(worker,'decodeDocument');
  // Shorten only the first worker deadline, keeping the real subprocess and second decode.
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  vi.spyOn(AbortSignal,'timeout').mockImplementationOnce(timeout)
    .mockImplementationOnce(() => timeout(1));
  const result = await createYouchuangProvider(send).generate(req,config);
  expect(send.mock.calls.map(([,options])=>options?.method)).toEqual(['POST','GET']);
  expect(decode).toHaveBeenCalledTimes(2);
  await expect(decode.mock.results[0].value).rejects.toBeInstanceOf(worker.DecoderTimeout);
  expect(decode.mock.calls[0][1]).toBe(decode.mock.calls[1][1]);
  expect(result.images[0]).toEqual({buffer:bytes,mime:'image/png'});
});

it('does not let an expired download deadline interrupt local processing after all bytes arrived', async () => {
  const download = new AbortController();
  const original = worker.decodeDocument;
  vi.spyOn(worker,'decodeDocument').mockImplementation((...args) => {
    download.abort();
    return original(...args);
  });
  await expect(remoteImage(response(),undefined,download.signal)).resolves.toEqual({buffer:bytes,mime:'image/png'});
});

it('limits a repeated timeout to two local attempts, no fallback provider or second POST', async () => {
  const send = vi.fn<typeof fetch>(async()=>Response.json({data:[{b64_json:png}]}));
  const decode = vi.spyOn(worker,'decodeDocument').mockRejectedValue(new worker.DecoderTimeout('timeout'));
  const next = vi.fn();
  await expect(runImageFallback([createYouchuangProvider(send),{id:'openai',generate:next}],()=>config,req))
    .rejects.toMatchObject({code:'image-local-decoder',message:expect.stringContaining('可能已计费')});
  expect(decode).toHaveBeenCalledTimes(2);
  expect(send).toHaveBeenCalledTimes(1);
  expect(next).not.toHaveBeenCalled();
});

it('honours cancellation and does not retry invalid content',async()=>{
  const caller = new AbortController();
  const decode = vi.spyOn(worker,'decodeDocument');
  await expect(remoteImage(new Response('broken',{headers:{'content-type':'image/png'}}),caller.signal)).rejects.toThrow();
  expect(decode).toHaveBeenCalledOnce();
  caller.abort();
  await expect(checkImageDecoder(caller.signal)).rejects.toBe(caller.signal.reason);
});
