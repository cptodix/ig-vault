import React from 'react';
import {AlertCircle, Camera, CheckCircle2, Loader2, X} from 'lucide-react';
import {CATEGORY_LABELS, type ArchiveStage, type VaultItem} from '../types';
import {GoogleSignInButton} from './GoogleSignInButton';

interface StatusBannerProps {
  stage: ArchiveStage;
  statusMessage: string;
  errorMessage: string | null;
  canUseScreenshotFallback: boolean;
  savedItem: VaultItem | null;
  needsAuthToFinishSave: boolean;
  isReconnect?: boolean;
  onSignInToFinish: () => void;
  onOpenScreenshotFallback: () => void;
  onDismiss: () => void;
}

const PROGRESS_STEPS: Array<{key: ArchiveStage; label: string}> = [
  {key: 'scraping', label: 'Mengambil postingan'},
  {key: 'analyzing', label: 'Menganalisis dengan Gemini'},
  {key: 'saving', label: 'Menyimpan ke Drive'},
];

export const StatusBanner: React.FC<StatusBannerProps> = ({
  stage,
  statusMessage,
  errorMessage,
  canUseScreenshotFallback,
  savedItem,
  needsAuthToFinishSave,
  isReconnect = false,
  onSignInToFinish,
  onOpenScreenshotFallback,
  onDismiss,
}) => {
  if (stage === 'idle' && !needsAuthToFinishSave) {
    return null;
  }

  const isWorking =
    stage === 'scraping' || stage === 'downloading' || stage === 'analyzing' || stage === 'saving';
  const currentStepIndex =
    stage === 'scraping' || stage === 'downloading'
      ? 0
      : stage === 'analyzing'
        ? 1
        : stage === 'saving'
          ? 2
          : stage === 'saved'
            ? 3
            : -1;

  return (
    <section
      aria-live="polite"
      className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 shadow-xs"
    >
      {isWorking && (
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <Loader2
                className="h-4 w-4 animate-spin text-blue-600 dark:text-blue-400 shrink-0"
                aria-hidden="true"
              />
              <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                {statusMessage}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            {PROGRESS_STEPS.map((step, idx) => {
              const active = idx === currentStepIndex;
              const complete = idx < currentStepIndex;
              return (
                <React.Fragment key={step.key}>
                  <span
                    className={
                      complete
                        ? 'font-semibold text-emerald-700 dark:text-emerald-400'
                        : active
                          ? 'font-semibold text-blue-600 dark:text-blue-400'
                          : 'text-slate-400 dark:text-slate-500'
                    }
                  >
                    {step.label}
                  </span>
                  {idx < PROGRESS_STEPS.length - 1 && (
                    <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">
                      →
                    </span>
                  )}
                </React.Fragment>
              );
            })}
          </div>
        </div>
      )}

      {needsAuthToFinishSave && !isWorking && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              {isReconnect
                ? 'Sesi Google Drive berakhir — postingan siap disimpan'
                : 'Postingan siap diproses & disimpan'}
            </p>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              {isReconnect
                ? 'Hubungkan ulang Google Drive agar IG Vault langsung mengarsipkan postingan ini ke Drive & Sheets.'
                : 'Masuk dengan Google agar IG Vault dapat menganalisis dan menyimpannya ke Google Drive bersama Anda.'}
            </p>
          </div>
          <GoogleSignInButton
            onClick={onSignInToFinish}
            label={isReconnect ? 'Hubungkan Ulang Google Drive' : 'Masuk untuk menyimpan'}
          />
        </div>
      )}

      {stage === 'error' && errorMessage && (
        <div className="flex flex-col gap-3">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <AlertCircle
                className="h-5 w-5 text-red-600 dark:text-red-400 shrink-0 mt-0.5"
                aria-hidden="true"
              />
              <div>
                <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Gagal mengarsipkan postingan secara otomatis
                </p>
                <p className="mt-0.5 text-xs leading-relaxed text-slate-600 dark:text-slate-400">
                  {errorMessage}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onDismiss}
              aria-label="Tutup status"
              className="inline-flex min-h-[44px] min-w-[44px] -mt-2 -mr-2 items-center justify-center rounded-xl text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-600 dark:hover:text-slate-200"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {canUseScreenshotFallback && (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={onOpenScreenshotFallback}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-slate-900 dark:bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 dark:hover:bg-blue-500 transition-colors"
              >
                <Camera className="h-4 w-4" aria-hidden="true" />
                <span>Gunakan Unggah Screenshot</span>
              </button>
            </div>
          )}
        </div>
      )}

      {stage === 'saved' && savedItem && (
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <CheckCircle2
              className="h-5 w-5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5"
              aria-hidden="true"
            />
            <div>
              <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Mengambil postingan → Menganalisis dengan Gemini → Disimpan ke Drive!
              </p>
              <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                <span className="font-semibold text-slate-800 dark:text-slate-200">
                  {savedItem.name}
                </span>
                <span aria-hidden="true"> · </span>
                <span>{CATEGORY_LABELS[savedItem.category]}</span>
                {savedItem.location && savedItem.location !== 'N/A' && (
                  <>
                    <span aria-hidden="true"> · </span>
                    <span>{savedItem.location}</span>
                  </>
                )}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Tutup notifikasi"
            className="inline-flex min-h-[44px] min-w-[44px] -mt-2 -mr-2 items-center justify-center rounded-xl text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-600 dark:hover:text-slate-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}
    </section>
  );
};
