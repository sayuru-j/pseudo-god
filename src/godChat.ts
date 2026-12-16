/**
 * God → man chat v1: keyword / need-driven scripted replies.
 * Short, confused, in-character — not a general chatbot.
 */

export interface GodChatContext {
  thirst: number;
  hunger: number;
  energy: number;
  alive: boolean;
  action: string;
  isSick: boolean;
  isConfused: boolean;
  /** Brain detail string, e.g. `exploring`, `seeking water`. */
  decisionDetail: string;
  inventoryCount: number;
}

/** Quick-send lines shown under the chat input. */
export const GOD_CHAT_PROMPTS = [
  'Who are you?',
  'Hello?',
  'Are you thirsty?',
  'Are you hungry?',
  'Go to sleep.',
  'What are you doing?',
] as const;

function pick(lines: readonly string[]): string {
  return lines[Math.floor(Math.random() * lines.length)]!;
}

function has(hay: string, ...needles: string[]): boolean {
  return needles.some((n) => hay.includes(n));
}

/** Strongest unmet need, or null if relatively fine. */
function urgentNeed(ctx: GodChatContext): 'thirst' | 'hunger' | 'energy' | 'sick' | null {
  if (ctx.isSick) return 'sick';
  if (ctx.thirst >= 70) return 'thirst';
  if (ctx.hunger >= 70) return 'hunger';
  if (ctx.energy <= 25) return 'energy';
  if (ctx.thirst >= 45) return 'thirst';
  if (ctx.hunger >= 45) return 'hunger';
  if (ctx.energy <= 40) return 'energy';
  return null;
}

function needLine(ctx: GodChatContext): string {
  switch (urgentNeed(ctx)) {
    case 'sick':
      return pick(['I feel... wrong.', 'My stomach...', '...hurt.']);
    case 'thirst':
      return pick(['Water...', 'So thirsty...', 'Need... drink.']);
    case 'hunger':
      return pick(['Hungry...', 'Something to eat...', 'Stomach... empty.']);
    case 'energy':
      return pick(['So tired...', 'Need... rest.', '...sleep.']);
    default:
      return pick(['...', 'I hear you.', '...yes?']);
  }
}

/**
 * Reply to a god message. Empty / whitespace → soft acknowledgment from needs.
 */
export function replyToGod(message: string, ctx: GodChatContext): string {
  if (!ctx.alive) {
    return pick(['...', '....', '']);
  }

  if (ctx.isConfused) {
    return pick([
      '...where did it all go?',
      'My things...',
      'It was here...',
    ]);
  }

  const t = message.trim().toLowerCase().replace(/[?!.,]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!t) return needLine(ctx);

  if (has(t, 'who are you', 'your name', 'who am i', 'what is your name')) {
    return pick([
      'I... don\'t know.',
      'Who... am I?',
      '...I forget.',
    ]);
  }

  if (has(t, 'who', 'name')) {
    return pick(['Who... are you?', 'I don\'t know... names.', '...who?']);
  }

  {
    const words = new Set(t.split(' '));
    if (words.has('hi') || words.has('hey') || has(t, 'hello', 'greetings')) {
      return pick(['Hello...?', '...who\'s there?', 'Hi...?', 'You can hear me?']);
    }
  }

  if (has(t, 'help', 'save', 'please')) {
    return pick(['Help... me?', 'I\'m trying...', '...please.']);
  }

  if (has(t, 'thirst', 'thirsty', 'water', 'drink', 'spring')) {
    if (ctx.thirst < 25) {
      return pick(['I\'m fine... for now.', 'Not thirsty.', 'Water can wait.']);
    }
    return pick(['Water...', 'Yes... drink.', 'Where is water?', 'So dry...']);
  }

  if (has(t, 'hunger', 'hungry', 'food', 'eat', 'berry', 'berries')) {
    if (ctx.hunger < 25) {
      return pick(['Not hungry.', 'I ate... enough.', 'Food can wait.']);
    }
    return pick(['Hungry...', 'Food...', 'Berry...?', 'Something to eat...']);
  }

  if (has(t, 'sleep', 'tired', 'rest', 'wake', 'energy')) {
    if (ctx.energy > 60 && !has(t, 'sleep', 'rest')) {
      return pick(['I\'m awake.', 'Not tired yet.', 'I can keep going.']);
    }
    if (has(t, 'wake', 'up')) {
      return pick(['I\'m up...', '...awake.', 'Yes...']);
    }
    return pick(['So tired...', 'Sleep...', 'Need to rest...', 'Eyes... heavy.']);
  }

  if (has(t, 'sick', 'poison', 'hurt', 'pain')) {
    if (ctx.isSick) {
      return pick(['I feel... wrong.', 'That berry...', 'Stomach hurts...']);
    }
    return pick(['I\'m alright...', 'Not sick.', '...fine.']);
  }

  if (has(t, 'fire', 'burn', 'hot', 'lightning', 'strike')) {
    return pick(['Bright...', 'Hot...', 'Stay back...', 'Fire...']);
  }

  if (has(t, 'what are you doing', 'what are you', 'doing', 'status', 'where')) {
    const detail = ctx.decisionDetail.trim();
    if (detail && detail !== 'idle') {
      return pick([
        `${detail}...`,
        `I was... ${detail}.`,
        `...${detail}.`,
      ]);
    }
    if (ctx.action !== 'idle') {
      return pick([`${ctx.action}...`, `I was ${ctx.action}...`]);
    }
    return needLine(ctx);
  }

  if (has(t, 'go ', 'walk', 'run', 'move', 'north', 'south', 'east', 'west')) {
    return pick(['Where...?', 'Which way?', 'I\'ll try...', '...okay.']);
  }

  if (has(t, 'look', 'see', 'listen', 'hear')) {
    return pick(['I\'m looking...', 'What was that?', '...huh?', 'Did you hear that?']);
  }

  if (has(t, 'god', 'lord', 'creator', 'pseudo')) {
    return pick(['...?', 'A voice...', 'Are you... real?', 'Who speaks?']);
  }

  if (has(t, 'inventory', 'pack', 'items', 'carry', 'stuff')) {
    if (ctx.inventoryCount <= 0) {
      return pick(['Nothing left...', 'Empty hands...', 'I carry nothing.']);
    }
    return pick([
      `I carry... ${ctx.inventoryCount}.`,
      'Things in my hands...',
      'I have... some.',
    ]);
  }

  if (has(t, 'thank', 'sorry', 'love')) {
    return pick(['...', 'Oh...', 'I... don\'t know what to say.']);
  }

  // Soft fallback — lean on needs / action rather than a witty AI line.
  return needLine(ctx);
}
