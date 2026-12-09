import { useCallback, useEffect, useRef, useState } from 'react';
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
  const activeUrlRef = useRef<string | null>(null);

  useEffect(() => {
    if (!enabled || !packId || !assetPath || packId === 'unavailable') {
      if (activeUrlRef.current) {
        URL.revokeObjectURL(activeUrlRef.current);
        activeUrlRef.current = null;
      }
      setState({ url: null, failed: false });
      return;
    }

    const controller = new AbortController();
    let active = true;
    let objectUrl: string | null = null;

    if (activeUrlRef.current) {
      URL.revokeObjectURL(activeUrlRef.current);
      activeUrlRef.current = null;
    }
    setState({ url: null, failed: false });

    void runtimeSession
      .fetchPackAssetBlob(packId, assetPath, controller.signal)
      .then((blob) => {
        if (!active || controller.signal.aborted) {
          return;
        }
        objectUrl = URL.createObjectURL(blob);
        activeUrlRef.current = objectUrl;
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
        if (activeUrlRef.current === objectUrl) {
          activeUrlRef.current = null;
        }
        objectUrl = null;
      }
    };
  }, [packId, assetPath, enabled]);

  const markFailed = useCallback(() => {
    if (activeUrlRef.current) {
      URL.revokeObjectURL(activeUrlRef.current);
      activeUrlRef.current = null;
    }
    setState((prev) => (prev.failed && prev.url === null ? prev : { url: null, failed: true }));
  }, []);

  return { ...state, markFailed };
}
