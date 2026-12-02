import type { Backend } from "../sync";

export interface ToolProps {
  backend: Backend;
  datasetId: number;
  /** Name der Liste (für Dateinamen im Export) */
  name: string;
  projectId?: number;
  columns: string[];
  creator: string;
  /** Spaltenzuordnung aus dem Kabelzug (u. a. beschriftet Ziel 1/2) */
  mapping: Record<string, string | undefined>;
  /** Einstellungen der Liste; bei zusammengefassten Blättern u. a. `sheets` und `sheet_column` */
  settings?: Record<string, unknown>;
}
