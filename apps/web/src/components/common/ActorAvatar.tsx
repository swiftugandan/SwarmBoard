import React, { useEffect, useState } from 'react';
import type { ActorProfile } from '@swarm/types';

interface ActorAvatarProps {
  profile?: ActorProfile | null;
  fallbackName?: string;
  size?: 'xs' | 'sm' | 'md' | 'lg';
  className?: string;
}

const SIZE_CLASSES: Record<NonNullable<ActorAvatarProps['size']>, string> = {
  xs: 'w-5 h-5 text-[9px]',
  sm: 'w-6 h-6 text-[10px]',
  md: 'w-8 h-8 text-xs',
  lg: 'w-10 h-10 text-sm',
};

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export const ActorAvatar: React.FC<ActorAvatarProps> = ({
  profile,
  fallbackName = 'Actor',
  size = 'sm',
  className = '',
}) => {
  const [imgFailed, setImgFailed] = useState(false);
  const name = profile?.name || fallbackName;
  const avatarUrl = profile?.avatarUrl;
  const isAgent = profile?.kind === 'agent';

  useEffect(() => {
    setImgFailed(false);
  }, [avatarUrl]);

  if (avatarUrl && !imgFailed) {
    return (
      <img
        src={avatarUrl}
        alt={name}
        title={profile ? `${profile.name} (${profile.id}) · ${profile.role}` : name}
        onError={() => setImgFailed(true)}
        className={`${SIZE_CLASSES[size]} rounded-full object-cover ring-1 ring-slate-200 bg-slate-100 shrink-0 ${className}`}
      />
    );
  }

  return (
    <span
      title={profile ? `${profile.name} (${profile.id}) · ${profile.role}` : name}
      className={`${SIZE_CLASSES[size]} rounded-full inline-flex items-center justify-center font-semibold shrink-0 ring-1 ${
        isAgent
          ? 'bg-slate-900 text-white ring-slate-800'
          : 'bg-slate-200 text-slate-700 ring-slate-300'
      } ${className}`}
    >
      {getInitials(name)}
    </span>
  );
};
