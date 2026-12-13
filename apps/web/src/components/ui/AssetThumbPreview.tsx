import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

export interface AssetThumbPreviewProps {
  src: string;
  alt: string;
  label?: string;
  sizeText?: string;
  className: string;
  loading?: "lazy" | "eager";
}

interface PopoverPos {
  left: number;
  top: number;
}

const POPOVER_W = 180;
const POPOVER_H_EST = 196;
const GAP = 10;

export function AssetThumbPreview({
  src,
  alt,
  label,
  sizeText,
  className,
  loading = "lazy",
}: AssetThumbPreviewProps) {
  const triggerRef = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<PopoverPos | null>(null);
  const [dims, setDims] = useState<{ w: number; h: number } | null>(null);

  const updatePosition = useCallback(() => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    let left = rect.right + GAP;
    if (left + POPOVER_W > vw - 12) {
      left = rect.left - POPOVER_W - GAP;
    }
    if (left < 12) {
      left = Math.max(12, Math.min(rect.left, vw - POPOVER_W - 12));
    }

    let top = rect.top + rect.height / 2 - POPOVER_H_EST / 2;
    top = Math.max(12, Math.min(top, vh - POPOVER_H_EST - 12));
    setPos({ left, top });
  }, []);

  const handleOpen = () => {
    updatePosition();
    setOpen(true);
  };

  const handleClose = () => {
    setOpen(false);
  };

  useEffect(() => {
    if (!open) return;
    const onScrollOrResize = () => updatePosition();
    window.addEventListener("scroll", onScrollOrResize, true);
    window.addEventListener("resize", onScrollOrResize);
    return () => {
      window.removeEventListener("scroll", onScrollOrResize, true);
      window.removeEventListener("resize", onScrollOrResize);
    };
  }, [open, updatePosition]);

  const metaParts: string[] = [];
  if (dims) metaParts.push(`${dims.w}×${dims.h}`);
  if (sizeText) metaParts.push(sizeText);

  return (
    <>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: 仅悬停触发缩略图预览浮层，非点击交互元素 */}
      <div
        ref={triggerRef}
        className={className}
        onMouseEnter={handleOpen}
        onMouseLeave={handleClose}
      >
        <img
          src={src}
          alt={alt}
          loading={loading}
          onLoad={(e) => {
            const img = e.currentTarget;
            if (img.naturalWidth > 0 && img.naturalHeight > 0) {
              setDims({ w: img.naturalWidth, h: img.naturalHeight });
            }
          }}
        />
      </div>
      {open &&
        pos &&
        createPortal(
          <div
            className="pl-asset-preview-popover"
            style={{ left: pos.left, top: pos.top }}
            role="tooltip"
          >
            <div className="pl-asset-preview-stage">
              <img src={src} alt={alt} />
            </div>
            {(label || metaParts.length > 0) && (
              <div className="pl-asset-preview-meta">
                {label && <div className="pl-asset-preview-name mono">{label}</div>}
                {metaParts.length > 0 && (
                  <div className="pl-asset-preview-info mono">{metaParts.join(" · ")}</div>
                )}
              </div>
            )}
          </div>,
          document.body,
        )}
    </>
  );
}
