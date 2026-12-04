export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

/** Server nicht erreichbar (offline, Server down) - im Gegensatz zu einer Antwort mit Fehlerstatus. */
export class OfflineError extends Error {
  constructor() {
    super("Server nicht erreichbar");
  }
}

type Listener = () => void;
const unauthorizedListeners = new Set<Listener>();
export const onUnauthorized = (fn: Listener) => {
  unauthorizedListeners.add(fn);
  return () => unauthorizedListeners.delete(fn);
};

export interface ApiOptions {
  method?: string;
  body?: unknown;
  form?: FormData;
  /** 401 nicht als "Sitzung abgelaufen" melden (z. B. Login-Formular, Share-Links) */
  quiet401?: boolean;
}

async function raw(path: string, opts: ApiOptions = {}): Promise<Response> {
  const headers: Record<string, string> = {};
  let body: BodyInit | undefined;
  if (opts.form) body = opts.form;
  else if (opts.body !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(opts.body);
  }
  let response: Response;
  try {
    response = await fetch(path, { method: opts.method ?? "GET", headers, body, credentials: "same-origin" });
  } catch {
    throw new OfflineError();
  }
  if (response.status === 401 && !opts.quiet401) unauthorizedListeners.forEach((fn) => fn());
  if (!response.ok) {
    let message = response.statusText;
    try {
      const data = await response.json();
      message = typeof data.detail === "string" ? data.detail : JSON.stringify(data.detail ?? data);
    } catch {
      /* Antwort ohne JSON */
    }
    throw new ApiError(response.status, message);
  }
  return response;
}

export async function api<T = unknown>(path: string, opts: ApiOptions = {}): Promise<T> {
  const response = await raw(path, opts);
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

export async function download(path: string, filename: string): Promise<void> {
  saveBlob({ blob: await (await raw(path)).blob(), filename });
}

export interface Fetched {
  blob: Blob;
  filename: string;
  headers: Headers;
}

function filenameFrom(response: Response, fallback: string): string {
  const header = response.headers.get("content-disposition") ?? "";
  const encoded = /filename\*=UTF-8''([^;]+)/i.exec(header);
  if (encoded) return decodeURIComponent(encoded[1]);
  const plain = /filename="?([^";]+)"?/i.exec(header);
  return plain ? plain[1] : fallback;
}

/** Datei per POST holen (Werkzeug-Export) und den vom Server vorgeschlagenen Namen mitliefern. */
export async function fetchFile(path: string, body: unknown, fallback = "export"): Promise<Fetched> {
  const response = await raw(path, { method: "POST", body });
  return { blob: await response.blob(), filename: filenameFrom(response, fallback), headers: response.headers };
}

export async function fetchGet(path: string, fallback = "datei"): Promise<Fetched> {
  const response = await raw(path);
  return { blob: await response.blob(), filename: filenameFrom(response, fallback), headers: response.headers };
}

// ---- Tabellenformat dieses Geräts ----

export type TableFormat = "xlsx" | "ods";
const FORMAT_KEY = "uwkm.tableFormat";
export const tableFormat = (): TableFormat => {
  try { return localStorage.getItem(FORMAT_KEY) === "ods" ? "ods" : "xlsx"; } catch { return "xlsx"; }
};
export const setTableFormat = (format: TableFormat): void => {
  try { localStorage.setItem(FORMAT_KEY, format); } catch { /* Speicher gesperrt: bleibt bei Excel */ }
};
/** Wird eine Datei vor dem Speichern nach .ods umgewandelt? Das Bautagebuch bleibt in der Firmenvorlage (.xlsx). */
export const wantsOds = (filename: string, format = tableFormat()): boolean =>
  format === "ods" && /\.xlsx$/i.test(filename) && !/^Bautagebuch_Nr/i.test(filename);

export function saveBlob({ blob, filename }: Pick<Fetched, "blob" | "filename">): void {
  if (!wantsOds(filename)) return store(blob, filename);
  const form = new FormData();
  form.append("file", blob, filename);
  // ohne Verbindung oder bei Fehler: lieber die Excel-Datei als gar keine
  void raw("/api/exceltools/to-ods", { method: "POST", form })
    .then(async (r) => store(await r.blob(), filename.replace(/\.xlsx$/i, ".ods")))
    .catch(() => store(blob, filename));
}

function store(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Datei-Upload mit Fortschritt (fetch kann das nicht). ``onProgress`` bekommt gesendete und gesamte Bytes. */
export function upload<T = unknown>(path: string, form: FormData, onProgress?: (loaded: number, total: number) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", path);
    xhr.timeout = 30 * 60_000;
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded, e.total);
    xhr.onerror = () => reject(new OfflineError());
    xhr.ontimeout = () => reject(new ApiError(0, "Zeitüberschreitung beim Hochladen."));
    xhr.onload = () => {
      if (xhr.status === 401) unauthorizedListeners.forEach((fn) => fn());
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          resolve(JSON.parse(xhr.responseText) as T);
        } catch {
          resolve(undefined as T);
        }
        return;
      }
      let message = xhr.statusText || `Fehler ${xhr.status}`;
      if (xhr.status === 413) {
        const from = xhr.getResponseHeader("server") ?? "unbekannt";
        message = `Abgelehnt mit 413 (zu groß) von „${from}“, nicht von der App. Limit dort prüfen, z. B. client_max_body_size.`;
      }
      try {
        const data = JSON.parse(xhr.responseText);
        message = typeof data.detail === "string" ? data.detail : JSON.stringify(data.detail ?? data);
      } catch {
        /* keine JSON-Antwort (z. B. Fehlerseite des Proxys) */
      }
      reject(new ApiError(xhr.status, message));
    };
    xhr.send(form);
  });
}
