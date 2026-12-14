import React, {useEffect, useState} from 'react';
import {Compass, MapPin, Shirt, Sparkles, Utensils} from 'lucide-react';
import type {VaultCategory} from '../types';

const memoryImageCache = new Map<string, string>();

interface DriveThumbnailProps {
  fileId: string;
  accessToken: string | null;
  instantDataUrl?: string;
  name: string;
  category: VaultCategory;
  onTokenExpired?: () => void;
}

async function fetchDriveImageBlobUrl(
  accessToken: string,
  fileId: string,
  onTokenExpired?: () => void
): Promise<string> {
  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`,
    {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    }
  );
  if (res.status === 401) {
    onTokenExpired?.();
    throw new Error('Sesi Google Drive berakhir.');
  }
  if (!res.ok) {
    throw new Error(`Gagal memuat gambar Drive (${res.status}).`);
  }
  const blob = await res.blob();
  return URL.createObjectURL(blob);
}

const CategoryIcon: React.FC<{category: VaultCategory}> = ({category}) => {
  switch (category) {
    case 'Food':
      return <Utensils className="h-7 w-7 text-slate-400 dark:text-slate-500" aria-hidden="true" />;
    case 'Place':
      return <MapPin className="h-7 w-7 text-slate-400 dark:text-slate-500" aria-hidden="true" />;
    case 'Fashion':
      return <Shirt className="h-7 w-7 text-slate-400 dark:text-slate-500" aria-hidden="true" />;
    case 'Activity':
      return <Compass className="h-7 w-7 text-slate-400 dark:text-slate-500" aria-hidden="true" />;
    default:
      return <Sparkles className="h-7 w-7 text-slate-400 dark:text-slate-500" aria-hidden="true" />;
  }
};

export const DriveThumbnail: React.FC<DriveThumbnailProps> = ({
  fileId,
  accessToken,
  instantDataUrl,
  name,
  category,
  onTokenExpired,
}) => {
  const [src, setSrc] = useState<string | null>(() => {
    if (instantDataUrl) return instantDataUrl;
    if (fileId && memoryImageCache.has(fileId)) {
      return memoryImageCache.get(fileId) || null;
    }
    return null;
  });
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (instantDataUrl) {
      setSrc(instantDataUrl);
      setFailed(false);
      return;
    }

    if (!fileId) {
      setSrc(null);
      return;
    }

    const cached = memoryImageCache.get(fileId);
    if (cached) {
      setSrc(cached);
      setFailed(false);
      return;
    }

    if (!accessToken) {
      return;
    }

    let cancelled = false;
    fetchDriveImageBlobUrl(accessToken, fileId, onTokenExpired)
      .then((blobUrl) => {
        memoryImageCache.set(fileId, blobUrl);
        if (!cancelled) {
          setSrc(blobUrl);
          setFailed(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setFailed(true);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [fileId, accessToken, instantDataUrl, onTokenExpired]);

  if (src && !failed) {
    return (
      <div className="relative aspect-4/3 w-full overflow-hidden bg-slate-100 dark:bg-slate-800">
        <img
          src={src}
          alt={name}
          referrerPolicy="no-referrer"
          loading="lazy"
          onError={() => setFailed(true)}
          className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.02]"
        />
      </div>
    );
  }

  return (
    <div className="relative flex aspect-4/3 w-full flex-col items-center justify-center gap-2 bg-gradient-to-br from-slate-100 via-slate-50 to-blue-50/50 dark:from-slate-800 dark:via-slate-900 dark:to-slate-800/80 px-6 text-center">
      <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-white dark:bg-slate-800 shadow-xs border border-slate-200/70 dark:border-slate-700">
        <CategoryIcon category={category} />
      </div>
      <p className="line-clamp-2 max-w-[22ch] text-xs font-medium text-slate-500 dark:text-slate-400">
        {name}
      </p>
    </div>
  );
};
