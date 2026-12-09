import type { CSSProperties } from 'react';
import { usePackAssetUrl } from '../hooks/usePackAssetUrl';
import type { AvatarState, CharacterPackManifest } from '../types/protocol';

interface AvatarCanvasProps {
  packId: string | null;
  manifest: CharacterPackManifest;
  avatarState: AvatarState;
  enabled: boolean;
  compact?: boolean;
}

export function AvatarCanvas({
  packId,
  manifest,
  avatarState,
  enabled,
  compact = false,
}: AvatarCanvasProps) {
  const stateAsset = manifest.avatar.fsm_states[avatarState] ?? manifest.avatar.fsm_states.idle;
  const { url, failed, markFailed } = usePackAssetUrl(
    packId,
    stateAsset.asset,
    enabled && Boolean(stateAsset.asset),
  );

  const isPixel = manifest.avatar.renderer === 'css_sprite';
  const showAnimatedSprite =
    Boolean(url) && !failed && isPixel && stateAsset.frames > 1 && stateAsset.fps > 0;
  const showImage = Boolean(url) && !failed && !showAnimatedSprite;

  const emblemAnimation =
    avatarState === 'happy' || avatarState === 'speaking' || avatarState === 'listening'
      ? 'daam-emblem-active 1.4s ease-in-out infinite'
      : avatarState === 'idle' || avatarState === 'sleepy'
        ? 'daam-emblem-idle 2.8s ease-in-out infinite'
        : undefined;

  const boxSizeClass = compact ? 'h-12 w-12' : 'h-20 w-20';

  if (showAnimatedSprite && url) {
    const durationSec = stateAsset.frames / stateAsset.fps;
    const stepCount = stateAsset.loop ? stateAsset.frames : Math.max(1, stateAsset.frames - 1);
    const spriteEnd = stateAsset.loop
      ? '-100%'
      : `-${((stateAsset.frames - 1) / stateAsset.frames) * 100}%`;
    const spriteStyle = {
      width: `${stateAsset.frames * 100}%`,
      height: '100%',
      backgroundImage: `url(${url})`,
      backgroundSize: '100% 100%',
      backgroundRepeat: 'no-repeat',
      imageRendering: 'pixelated',
      '--daam-sprite-end': spriteEnd,
      animationName: 'daam-sprite-strip',
      animationDuration: `${durationSec}s`,
      animationTimingFunction: `steps(${stepCount}, end)`,
      animationIterationCount: stateAsset.loop ? 'infinite' : '1',
      animationFillMode: stateAsset.loop ? 'none' : 'forwards',
    } as CSSProperties;
    return (
      <div
        data-testid="avatar-sprite"
        className={`relative overflow-hidden rounded-lg border border-slate-700/60 bg-slate-950/60 ${boxSizeClass}`}
        aria-label={stateAsset.caption ?? avatarState}
      >
        <div style={spriteStyle} />
        <img src={url} alt="" onError={markFailed} className="hidden" />
      </div>
    );
  }

  if (showImage && url) {
    return (
      <div
        data-testid="avatar-image"
        className={`overflow-hidden rounded-lg border border-slate-700/60 bg-slate-950/60 ${boxSizeClass}`}
      >
        <img
          src={url}
          alt={stateAsset.caption ?? avatarState}
          draggable={false}
          onError={markFailed}
          className="h-full w-full object-contain"
          style={{ imageRendering: isPixel ? 'pixelated' : 'auto' }}
        />
      </div>
    );
  }

  return (
    <div
      data-testid="avatar-glyph"
      className="rounded-md border px-2 py-0.5 font-mono text-xs font-bold leading-tight tracking-wider"
      style={{
        borderColor: manifest.theme.accent_color,
        color: manifest.theme.accent_color,
        animation: emblemAnimation,
      }}
    >
      {stateAsset.fallback_glyph}
    </div>
  );
}
