import { useEffect, useState } from "react";
import { loadRows } from "./db";
import type { Row } from "./localEngine";
import type { Backend } from "./sync";

/** Lokal gespeicherte Zeilen einer Liste (auch offline). Wird beim Öffnen und danach regelmäßig neu gelesen. */
export function useLocalRows(backend: Backend, refreshMs = 4000): { rows: Row[]; ready: boolean } {
  const [rows, setRows] = useState<Row[]>([]);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let alive = true;
    const read = async () => {
      const list = await loadRows(backend.key);
      if (alive) {
        setRows(list.map((r) => ({ id: r.id, data: r.data })));
        setReady(true);
      }
    };
    void read();
    const timer = window.setInterval(() => void read(), refreshMs);
    return () => { alive = false; window.clearInterval(timer); };
  }, [backend.key, refreshMs]);
  return { rows, ready };
}
