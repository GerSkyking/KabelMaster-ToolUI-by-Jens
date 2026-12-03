// @Erwähnungen im Tagesbericht: Vorschläge beim Tippen und Hervorhebung im Text.
export interface Member { user_id: number; username: string; display_name: string }

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Text mit hervorgehobenen Erwähnungen (`names` = vom Server erkannte Benutzernamen). */
export function MentionText({ text, names = [] }: { text: string; names?: string[] }) {
  if (!names.length) return <>{text}</>;
  const longest = [...names].sort((a, b) => b.length - a.length).map(escape).join("|");
  const parts = text.split(new RegExp(`(@(?:${longest})(?![\\w-]|\\.\\w))`, "i"));
  return <>{parts.map((part, i) => (i % 2 ? <mark className="mention" key={i}>{part}</mark> : part))}</>;
}

const OPEN = /(^|\s)@([\w.-]*)$/;

/** Mitglieder, die zum angefangenen "@…" am Textende passen. */
export function suggestMembers(text: string, members: Member[]): Member[] {
  const match = OPEN.exec(text);
  if (!match) return [];
  const start = match[2].toLowerCase();
  return members.filter((m) => m.username.toLowerCase() !== start
    && (m.username.toLowerCase().startsWith(start) || m.display_name.toLowerCase().includes(start))).slice(0, 8);
}

export const insertMention = (text: string, username: string) => text.replace(OPEN, `$1@${username} `);