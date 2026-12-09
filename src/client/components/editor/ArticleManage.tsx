import { useState } from 'react';
import { Button, Menu, Modal } from '@deepseek-ai/dsh-client-ui-primitives';
import type { ArticleDetail } from '@/shared/contract';
import { CodeChip } from '../bits';
import { Icon } from '../Icon';
import { useStore } from '../../store';

/**
 * 文章级管理菜单（uiux-workbench-delta §1-7）：原文章库表格的编辑/去修复/删除
 * 收进编辑器页头 ⋯ 菜单（重命名/删除）。重命名走 article/save（同稿保存新标题）；
 * 删除走 article/delete 二次确认，删除后回工作区。
 */

export function ArticleManage({
  article,
  onChanged,
  onDeleted,
  onHistory,
  finishEdits,
}: {
  article: ArticleDetail;
  onChanged: (next: ArticleDetail) => void;
  onDeleted: () => void;
  onHistory?: () => void;
  finishEdits?: () => Promise<ArticleDetail> | undefined;
}) {
  const store = useStore();
  const { rpc, refreshSnapshot, toast } = store;
  const [menuOpen, setMenuOpen] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameDraft, setRenameDraft] = useState(article.title);
  const [renameBusy, setRenameBusy] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);

  async function confirmRename() {
    const title = renameDraft.trim();
    if (!title || renameBusy) return;
    setRenameBusy(true);
    try {
      const current = await finishEdits?.() ?? article;
      const saved = await rpc.call<ArticleDetail>('article/save', {
        id: article.id,
        expectedUpdatedAt: current.updatedAt,
        slug: current.slug,
        title,
        digest: current.digest,
        markdown: current.markdown,
        theme: current.theme,
      });
      onChanged(saved);
      setRenameOpen(false);
      toast.push({ kind: 'success', title: '已重命名', detail: title });
      await refreshSnapshot();
    } catch (error) {
      toast.push({ kind: 'error', title: '重命名失败', detail: error instanceof Error ? error.message : String(error) });
    } finally {
      setRenameBusy(false);
    }
  }

  async function confirmDelete() {
    if (deleteBusy) return;
    setDeleteBusy(true);
    try {
      const current = await finishEdits?.() ?? article;
      const result = await rpc.call<{ deleted: boolean; deletedAt?: string }>('article/delete', {
        id: article.id, expectedUpdatedAt: current.updatedAt,
      });
      if (!result.deleted && !result.deletedAt) throw Error('当前工作区没有这篇稿件。');
      toast.push({
        kind: 'success', title: '已删除《' + current.title + '》',
        ...(result.deletedAt ? { actionLabel: '撤销删除', onAction: async () => {
          try {
            await rpc.call('article/recover', { id: article.id, deletedAt: result.deletedAt });
            await refreshSnapshot();
            toast.push({ kind: 'success', title: '已恢复《' + current.title + '》' });
          } catch (error) {
            toast.push({ kind: 'error', title: '恢复失败', detail: error instanceof Error ? error.message : String(error) });
          }
        } } : {}),
      });
      setDeleteOpen(false);
      onDeleted();
      await refreshSnapshot();
    } catch (error) {
      toast.push({ kind: 'error', title: '删除失败', detail: error instanceof Error ? error.message : String(error) });
    } finally {
      setDeleteBusy(false);
    }
  }

  return (
    <>
      <Menu
        portal
        open={menuOpen}
        anchor={
          <button
            type="button"
            className="ww-editor-head__menu"
            data-testid="ww-article-menu"
            aria-expanded={menuOpen}
            aria-haspopup="menu"
            title="文章管理"
            aria-label="文章管理"
            onClick={() => setMenuOpen((open) => !open)}
          >
            <Icon name="ellipsis" size={16} />
          </button>
        }
        items={[
          ...(onHistory ? [{ id: 'history', label: '版本记录', icon: <Icon name="history" size={16} /> }] : []),
          { id: 'rename', label: '重命名', icon: <Icon name="square-pen" size={16} /> },
          { id: 'delete', label: '删除', icon: <Icon name="trash-2" size={16} />, danger: true },
        ]}
        onSelect={(id) => {
          setMenuOpen(false);
          if (id === 'history') { onHistory?.(); return; }
          if (id === 'rename') {
            setRenameDraft(article.title);
            setRenameOpen(true);
          } else if (id === 'delete') {
            setDeleteOpen(true);
          }
        }}
        onClose={() => setMenuOpen(false)}
        align="end"
      />

      <Modal
        className="ww-workbench-dialog"
        open={renameOpen}
        onClose={() => setRenameOpen(false)}
        title="重命名文章"
        closeLabel="取消重命名"
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => setRenameOpen(false)}>取消</Button>
            <Button variant="primary" size="sm" className="ww-btn-accent" onClick={() => void confirmRename()} disabled={renameBusy || renameDraft.trim().length === 0}>
              {renameBusy ? '保存中…' : '保存'}
            </Button>
          </>
        }
      >
        <input
          type="text"
          className="ww-rename-input"
          value={renameDraft}
          onChange={(event) => setRenameDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') void confirmRename();
          }}
          aria-label="新标题"
        />
      </Modal>

      <Modal
        className="ww-workbench-dialog"
        open={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        title={`删除《${article.title}》`}
        closeLabel="取消删除"
        description="稿件将从工作区移除，附件和交付历史会保留。删除后可在提示中撤销。"
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => setDeleteOpen(false)}>取消</Button>
            <Button variant="ghost" size="sm" className="ww-danger-ghost" onClick={() => void confirmDelete()} disabled={deleteBusy}>
              {deleteBusy ? '删除中…' : '确认删除'}
            </Button>
          </>
        }
      >
        <p className="ww-modal-note">
          稿件标识 <CodeChip>{article.slug}</CodeChip>
        </p>
      </Modal>
    </>
  );
}
