import React, {useState} from 'react';
import {ExternalLink, FolderOpen, Pencil, Trash2} from 'lucide-react';
import {CATEGORY_LABELS, VAULT_CATEGORIES, type VaultCategory, type VaultItem} from '../types';
import {DriveThumbnail} from './DriveThumbnail';

interface VaultCardProps {
  item: VaultItem;
  accessToken: string | null;
  instantDataUrl?: string;
  matchReason?: string;
  onRequestEdit: (
    item: VaultItem,
    updates: {name: string; category: VaultCategory; location: string}
  ) => void;
  onRequestDelete: (item: VaultItem) => void;
  onTokenExpired?: () => void;
}

function isSafeHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function formatSavedDate(ts: string): string {
  if (!ts) return '';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return ts.slice(0, 10);
  return d.toLocaleDateString('id-ID', {day: 'numeric', month: 'short', year: 'numeric'});
}

export const VaultCard: React.FC<VaultCardProps> = ({
  item,
  accessToken,
  instantDataUrl,
  matchReason,
  onRequestEdit,
  onRequestDelete,
  onTokenExpired,
}) => {
  const [isEditing, setIsEditing] = useState(false);
  const [editName, setEditName] = useState(item.name);
  const [editCategory, setEditCategory] = useState<VaultCategory>(item.category);
  const [editLocation, setEditLocation] = useState(item.location);

  const safeIgUrl = isSafeHttpUrl(item.instagramUrl) ? item.instagramUrl : null;
  const safeDriveUrl = isSafeHttpUrl(item.driveFolderUrl) ? item.driveFolderUrl : null;
  const dateLabel = formatSavedDate(item.timestamp);

  const handleStartEdit = () => {
    setEditName(item.name);
    setEditCategory(item.category);
    setEditLocation(item.location);
    setIsEditing(true);
  };

  const handleSubmitEdit = (e: React.FormEvent) => {
    e.preventDefault();
    onRequestEdit(item, {
      name: editName.trim() || item.name,
      category: editCategory,
      location: editLocation.trim() || 'N/A',
    });
    setIsEditing(false);
  };

  return (
    <article className="group flex flex-col overflow-hidden rounded-2xl border border-slate-200/90 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xs transition-shadow hover:shadow-md dark:hover:shadow-slate-950/50">
      <DriveThumbnail
        fileId={item.imageFileId}
        accessToken={accessToken}
        instantDataUrl={instantDataUrl}
        name={item.name}
        category={item.category}
        onTokenExpired={onTokenExpired}
      />

      <div className="flex flex-1 flex-col p-4 sm:p-5">
        {isEditing ? (
          <form onSubmit={handleSubmitEdit} className="space-y-3">
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                Nama
              </label>
              <input
                type="text"
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                required
                className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus:border-blue-600 focus:bg-white dark:focus:bg-slate-950 focus:outline-none"
              />
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Kategori
                </label>
                <select
                  value={editCategory}
                  onChange={(e) => setEditCategory(e.target.value as VaultCategory)}
                  className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus:border-blue-600 focus:bg-white dark:focus:bg-slate-950 focus:outline-none"
                >
                  {VAULT_CATEGORIES.map((cat) => (
                    <option key={cat} value={cat}>
                      {CATEGORY_LABELS[cat]}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Lokasi
                </label>
                <input
                  type="text"
                  value={editLocation}
                  onChange={(e) => setEditLocation(e.target.value)}
                  className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus:border-blue-600 focus:bg-white dark:focus:bg-slate-950 focus:outline-none"
                />
              </div>
            </div>
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setIsEditing(false)}
                className="min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 px-3.5 py-2 text-xs font-semibold text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                Batal
              </button>
              <button
                type="submit"
                className="min-h-[44px] rounded-xl bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700"
              >
                Simpan Perubahan
              </button>
            </div>
          </form>
        ) : (
          <>
            <div className="flex items-start justify-between gap-2">
              <h3 className="text-lg font-bold leading-snug text-slate-900 dark:text-slate-100 tracking-wide line-clamp-2">
                {item.name}
              </h3>
              <div className="flex items-center -mr-2 -mt-1 shrink-0">
                <button
                  type="button"
                  onClick={handleStartEdit}
                  aria-label={`Edit ${item.name}`}
                  className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-slate-400 dark:text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-700 dark:hover:text-slate-200 transition-colors"
                >
                  <Pencil className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => onRequestDelete(item)}
                  aria-label={`Hapus ${item.name}`}
                  className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-slate-400 dark:text-slate-500 hover:bg-red-50 dark:hover:bg-red-950/50 hover:text-red-600 dark:hover:text-red-400 transition-colors"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            </div>

            {/* Clean unboxed metadata with typographic separators */}
            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs font-medium text-slate-500 dark:text-slate-400">
              <span className="text-blue-700 dark:text-blue-400 font-semibold">
                {CATEGORY_LABELS[item.category]}
              </span>
              {item.location && item.location !== 'N/A' && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{item.location}</span>
                </>
              )}
              {dateLabel && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="tabular-nums">{dateLabel}</span>
                </>
              )}
            </div>

            {matchReason && (
              <div className="mt-3 rounded-xl border border-blue-200/80 dark:border-blue-900/70 bg-blue-50/70 dark:bg-blue-950/40 px-3 py-2 text-xs leading-relaxed text-blue-900 dark:text-blue-200">
                <span className="font-semibold">Cocok dengan ingatan:</span> {matchReason}
              </div>
            )}

            {item.summary.length > 0 && (
              <ul className="mt-3.5 space-y-1.5 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
                {item.summary.slice(0, 3).map((bullet, idx) => (
                  <li key={idx} className="flex items-start gap-2">
                    <span
                      className="mt-2 h-1 w-1 shrink-0 rounded-full bg-slate-400 dark:bg-slate-500"
                      aria-hidden="true"
                    />
                    <span>{bullet}</span>
                  </li>
                ))}
              </ul>
            )}

            <div className="mt-auto pt-4 flex items-center gap-2.5">
              {safeIgUrl ? (
                <a
                  href={safeIgUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex flex-1 min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors whitespace-nowrap"
                >
                  <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>Buka Post IG</span>
                </a>
              ) : (
                <span className="inline-flex flex-1 min-h-[44px] items-center justify-center rounded-xl border border-slate-100 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/50 px-3 py-2 text-xs font-medium text-slate-400 dark:text-slate-500 whitespace-nowrap">
                  Unggahan Screenshot
                </span>
              )}

              {safeDriveUrl && (
                <a
                  href={safeDriveUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex flex-1 min-h-[44px] items-center justify-center gap-1.5 rounded-xl bg-slate-900 dark:bg-blue-600 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800 dark:hover:bg-blue-500 transition-colors whitespace-nowrap"
                >
                  <FolderOpen className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>Buka di Drive</span>
                </a>
              )}
            </div>
          </>
        )}
      </div>
    </article>
  );
};
