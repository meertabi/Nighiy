/**
 * Round 43: Miko's slash commands (Telegram bot-command style).
 * Typing "/" at the start of a message in the Miko chat lists these with a short description; the list
 * narrows as you type. Picking a command without arguments sends it at once (like Telegram); a command
 * that needs a link is put into the box ("/add stickers ") so the link can be pasted after it.
 * The server answers them in server/stickerPacks.ts (handleStickerCommand) - keep both lists in sync.
 */
export interface MikoCommand {
  /** exactly what is inserted / sent, e.g. "/add stickers" */
  command: string;
  description: string;
  /** shown greyed after the command, e.g. "<link>"; commands with an argument are inserted, not sent */
  arg?: string;
}

export const MIKO_COMMANDS: MikoCommand[] = [
  { command: '/book', arg: '<book name or ISBN>', description: 'Find a book by name or ISBN in P2P Books or the secondary bot' },
  { command: '/add stickers', arg: '<link>', description: 'Add a sticker pack (Telegram or getstickerpack.com, animated too)' },
  { command: '/remove stickers', arg: '<link>', description: 'Remove a sticker pack' },
  { command: '/stickers', description: 'How sticker packs work' },
  { command: '/help', description: 'Everything Miko can do' },
];

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ');

/**
 * The commands to suggest for the composer text, or [] when the list should be hidden.
 * Only while the message starts with "/" and the caret is still inside the command part.
 */
export function findMikoCommandSuggestions(text: string, caret: number | null | undefined): MikoCommand[] {
  const pos = typeof caret === 'number' ? caret : text.length;
  if (pos !== text.length && /\S/.test(text.slice(pos))) return [];
  const before = text.slice(0, pos);
  if (!/^\/[A-Za-z ]{0,24}$/.test(before)) return [];
  const typed = norm(before);
  return MIKO_COMMANDS.filter((c) => {
    const name = norm(c.command);
    return name.startsWith(typed) || (typed.length > 1 && name.replace(/ /g, '').startsWith(typed.replace(/ /g, '')));
  });
}
