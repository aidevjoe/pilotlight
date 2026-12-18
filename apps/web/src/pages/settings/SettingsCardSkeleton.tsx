import { Card } from "../../components/ui/index.js";

export function SettingsCardSkeleton({ cards = 2, rows = 3 }: { cards?: number; rows?: number }) {
  return (
    <>
      {Array.from({ length: cards }, (_, cardIdx) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: static skeleton placeholders never reorder
        <Card key={`sk-set-card-${cardIdx}`}>
          <div className="pl-skeleton" style={{ width: 156, height: 18 }} />
          <div className="pl-setting-list" aria-busy="true">
            {Array.from({ length: rows }, (_, rowIdx) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: static skeleton placeholders never reorder
              <div key={`sk-set-row-${cardIdx}-${rowIdx}`} className="pl-setting-row">
                <div className="pl-setting-row-info">
                  <div
                    className="pl-skeleton"
                    style={{ width: `${34 + rowIdx * 8}%`, height: 15 }}
                  />
                  <div
                    className="pl-skeleton"
                    style={{ width: `${62 - rowIdx * 6}%`, height: 12, marginTop: 4 }}
                  />
                </div>
                <div
                  className="pl-skeleton"
                  style={{ width: 120, height: 32, borderRadius: 8, flexShrink: 0 }}
                />
              </div>
            ))}
          </div>
        </Card>
      ))}
    </>
  );
}
