// Eigene Rückfragen und Eingaben statt der Browser-Fenster: passen zur Oberfläche, sind am Handy gut zu treffen und
// funktionieren auch in der installierten App. Ohne React, damit sie von überall aufgerufen werden können.

interface Options {
  title?: string;
  ok?: string;
  cancel?: string | null; // null: nur Bestätigen
  danger?: boolean;
  input?: { value?: string; type?: "text" | "password" | "multiline"; label?: string };
}

function open(message: string, options: Options): Promise<string | null> {
  const dialog = document.createElement("dialog");
  dialog.className = "app-dialog";
  const form = document.createElement("form");
  form.method = "dialog";

  const add = <K extends keyof HTMLElementTagNameMap>(parent: HTMLElement, tag: K, text = "", className = "") => {
    const el = document.createElement(tag);
    el.textContent = text; // nie als HTML: Namen aus Listen und Projekten stehen hier drin
    if (className) el.className = className;
    parent.appendChild(el);
    return el;
  };

  if (options.title) add(form, "h2", options.title);
  const text = add(form, "p", message, "app-dialog-text");
  text.id = `dlg-${Math.random().toString(36).slice(2, 8)}`;
  dialog.setAttribute("aria-describedby", text.id);

  let field: HTMLInputElement | HTMLTextAreaElement | null = null;
  if (options.input) {
    const { type = "text", value = "", label } = options.input;
    if (type === "multiline") {
      field = add(form, "textarea");
      field.rows = 4;
    } else {
      field = add(form, "input");
      field.type = type;
      if (type === "password") field.autocomplete = "new-password";
    }
    field.value = value;
    field.setAttribute("aria-label", label ?? message);
  }

  const actions = add(form, "div", "", "app-dialog-actions");
  if (options.cancel !== null) {
    const cancel = add(actions, "button", options.cancel ?? "Abbrechen");
    cancel.type = "button";
    cancel.addEventListener("click", () => dialog.close(""));
  }
  const ok = add(actions, "button", options.ok ?? "OK", options.danger ? "primary danger-fill" : "primary");
  ok.type = "submit";
  ok.value = "ok";

  dialog.appendChild(form);
  document.body.appendChild(dialog);
  return new Promise((resolve) => {
    dialog.addEventListener("close", () => {
      const accepted = dialog.returnValue === "ok";
      dialog.remove();
      resolve(accepted ? field?.value ?? "" : null);
    });
    dialog.showModal();
    // bei gefährlichen Aktionen liegt der Fokus auf "Abbrechen", damit Enter nichts löscht
    (field ?? (options.danger ? actions.querySelector("button")! : ok)).focus();
  });
}

export const confirmDialog = async (message: string, options: Omit<Options, "input"> = {}): Promise<boolean> =>
  (await open(message, options)) !== null;

/** Eingegebener Text, oder null bei Abbruch. */
export const promptDialog = (message: string, value = "", options: Omit<Options, "input"> & { type?: "text" | "password" | "multiline" } = {}) =>
  open(message, { ok: "Speichern", ...options, input: { value, type: options.type } });

export const notify = async (message: string): Promise<void> => { await open(message, { cancel: null }); };
