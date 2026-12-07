import { useState } from "react";
import { Crosshair, RotateCcw, Save } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { Calibration, Pt } from "@/lib/vision/fusion";
import type { CameraRole } from "@/lib/vision/types";

interface Props {
  snapshot: (role: CameraRole) => Promise<Blob | null>;
  onSave: (cal: Calibration) => void;
  onCancel: () => void;
}

const ROLES: { role: CameraRole; title: string }[] = [
  { role: "primary", title: "Камер А" },
  { role: "secondary", title: "Камер Б" },
];

/** Herder taps the same 4 ground marks (posts, stones) in both camera snapshots, in the same order. */
export function CalibrationPanel({ snapshot, onSave, onCancel }: Props) {
  const [images, setImages] = useState<Partial<Record<CameraRole, string>>>({});
  const [points, setPoints] = useState<Record<CameraRole, Pt[]>>({ primary: [], secondary: [] });
  const [taken, setTaken] = useState(false);

  const take = async () => {
    const next: Partial<Record<CameraRole, string>> = {};
    for (const { role } of ROLES) {
      const b = await snapshot(role);
      if (b) next[role] = URL.createObjectURL(b);
    }
    setImages(next);
    setPoints({ primary: [], secondary: [] });
    setTaken(true);
  };

  const tap = (role: CameraRole, e: React.MouseEvent<HTMLDivElement>) => {
    if (points[role].length >= 4) return;
    const r = e.currentTarget.getBoundingClientRect();
    const p: Pt = [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height];
    setPoints((s) => ({ ...s, [role]: [...s[role], p] }));
  };

  const ready = points.primary.length === 4 && points.secondary.length === 4;

  return (
    <div className="rounded-2xl border bg-card p-5 shadow-soft">
      <h2 className="flex items-center gap-2 text-base font-semibold"><Crosshair className="h-4 w-4" /> Хоёр камерыг тааруулах</h2>
      <p className="mt-1 text-sm text-muted-foreground">
        Газар дээрх 4 тэмдгийг (шон, чулуу) сонгоод хоёр зураг дээр <b>ижил дарааллаар</b> дарна уу. Камерууд дараа нь хөдлөхгүй байх ёстой.
      </p>
      {!taken ? (
        <Button className="mt-4" onClick={take}>Хоёр камераас зураг авах</Button>
      ) : (
        <div className="mt-4 grid gap-4 md:grid-cols-2">
          {ROLES.map(({ role, title }) => (
            <div key={role}>
              <p className="mb-1.5 text-sm font-medium">{title} · {points[role].length}/4</p>
              <div className="relative aspect-video cursor-crosshair overflow-hidden rounded-xl bg-forest" onClick={(e) => tap(role, e)}>
                {images[role] ? (
                  <img src={images[role]} alt={`${title} зураг`} className="absolute inset-0 h-full w-full object-cover" />
                ) : (
                  <div className="absolute inset-0 flex items-center justify-center text-xs text-stage-foreground/60">Камерын зураг алга — талбай дээр дарна уу</div>
                )}
                {points[role].map(([x, y], i) => (
                  <span key={i} className="absolute flex h-6 w-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-accent text-xs font-bold text-accent-foreground" style={{ left: `${x * 100}%`, top: `${y * 100}%` }}>{i + 1}</span>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
      <div className="mt-4 flex flex-wrap gap-2">
        {taken && <Button variant="outline" onClick={() => setPoints({ primary: [], secondary: [] })}><RotateCcw /> Цэгүүдийг арилгах</Button>}
        <Button disabled={!ready} onClick={() => onSave(points)}><Save /> Хадгалах</Button>
        <Button variant="ghost" onClick={onCancel}>Болих</Button>
      </div>
    </div>
  );
}
