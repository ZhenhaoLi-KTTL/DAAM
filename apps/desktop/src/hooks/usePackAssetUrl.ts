import { useCallback, useEffect, useState } from 'react';
import { runtimeSession } from '../transport/client';

interface AssetState {
  url: string | null;
  failed: boolean;
}

export function usePackAssetUrl(
  packId: string | null,
  assetPath: string | null,
  enabled: boolean,
): AssetState & { markFailed: () => void } {
  const [state, setState] = useState<AssetState>({ url: null, failed: false });

  useEffect(() => {
    if (!enabled || !packId || !assetPath || packId === 'unavailable') {
      setState({ url: null, failed: false });
      return;
    }

    const controller = new AbortController();
    let active = true;
    let objectUrl: string | null = null;

    setState({ url: null, failed: false });

    void runtimeSession
      .fetchPackAssetBlob(packId, assetPath, controller.signal)
      .then((blob) => {
        if (!active || controller.signal.aborted) {
          return;
        }
        objectUrl = URL.createObjectURL(blob);
        setState({ url: objectUrl, failed: false });
      })
      .catch(() => {
        if (!active || controller.signal.aborted) {
          return;
        }
        setState({ url: null, failed: true });
      });

    return () => {
      active = false;
      controller.abort();
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
        objectUrl = null;
      }
    };
  }, [packId, assetPath, enabled]);

  const markFailed = useCallback(() => {
    setState((prev) => (prev.failed && prev.url === null ? prev : { url: null, failed: true }));
  }, []);

  return { ...state, markFailed };
}
