import React from 'react';
import {ExternalLink, FileSpreadsheet, FolderOpen, Users, X} from 'lucide-react';
import type {WorkspaceSetup} from '../lib/googleWorkspace';

interface ShareVaultModalProps {
  open: boolean;
  workspace: WorkspaceSetup | null;
  userEmail: string | null;
  onSwitchAccount: () => void;
  onSignOut: () => void;
  onClose: () => void;
}

export const ShareVaultModal: React.FC<ShareVaultModalProps> = ({
  open,
  workspace,
  userEmail,
  onSwitchAccount,
  onSignOut,
  onClose,
}) => {
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/70 backdrop-blur-xs p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="share-vault-title"
    >
      <div className="w-full max-w-md rounded-3xl bg-white dark:bg-slate-900 p-6 shadow-xl border border-slate-200 dark:border-slate-800">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-50 dark:bg-blue-950/60 text-blue-600 dark:text-blue-400">
              <Users className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <h3 id="share-vault-title" className="text-lg font-bold text-slate-900 dark:text-slate-100">
                Vault Bersama &amp; Akun
              </h3>
              {userEmail && (
                <p className="text-xs text-slate-500 dark:text-slate-400 truncate max-w-[240px]">
                  {userEmail}
                </p>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup"
            className="inline-flex min-h-[44px] min-w-[44px] -mt-2 -mr-2 items-center justify-center rounded-xl text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-600 dark:hover:text-slate-200"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="mt-4 space-y-3 text-sm text-slate-600 dark:text-slate-300">
          <p className="leading-relaxed">
            Untuk berbagi satu arsip bersama pasangan, bagikan folder{' '}
            <strong className="text-slate-900 dark:text-white">IG Vault</strong> di Google Drive ke akun Gmail pasangan Anda sebagai{' '}
            <strong className="text-slate-900 dark:text-white">Editor</strong>. Saat pasangan masuk di sini dengan Google, IG Vault otomatis membuka folder dan sheet yang sama.
          </p>

          {workspace && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
              <a
                href={workspace.rootFolderUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors"
              >
                <FolderOpen className="h-4 w-4 text-blue-600 dark:text-blue-400" aria-hidden="true" />
                <span>Folder IG Vault</span>
                <ExternalLink className="h-3 w-3 text-slate-400" aria-hidden="true" />
              </a>

              <a
                href={workspace.spreadsheetUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors"
              >
                <FileSpreadsheet className="h-4 w-4 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                <span>IG Vault Index</span>
                <ExternalLink className="h-3 w-3 text-slate-400" aria-hidden="true" />
              </a>
            </div>
          )}
        </div>

        <div className="mt-6 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 dark:border-slate-800 pt-4">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onSwitchAccount}
              className="min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 px-3.5 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              Ganti Akun
            </button>
            <button
              type="button"
              onClick={onSignOut}
              className="min-h-[44px] rounded-xl px-3.5 py-2 text-xs font-semibold text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40"
            >
              Keluar
            </button>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] rounded-xl bg-slate-900 dark:bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 dark:hover:bg-blue-500"
          >
            Selesai
          </button>
        </div>
      </div>
    </div>
  );
};
