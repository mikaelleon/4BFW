// Developer-only DM commands ("dev ..."). Off unless DEV_USER_ID and DEV_PIN are both set. Anyone else who types them
// gets the normal bot behaviour. Messages are always signed with the developer's name, never anonymous.
// State is in memory: a restart locks the session, forgets reply forwarding and resets the send limits.
import { createHash, timingSafeEqual } from 'node:crypto';
import { EmbedBuilder } from 'discord.js';
import { COLOR } from './format.js';

const SESSION_MS = 10 * 60_000;
const LOCK_MS = 10 * 60_000;
const MAX_FAILS = 3;
const DAY_MS = 24 * 60 * 60_000;
const REPLY_MS = 7 * DAY_MS;
const DAILY_LIMIT = 5;

let unlockedUntil = 0;
let lockedUntil = 0;
let fails = 0;
const sent = new Map(); // userId -> time of the last message to them
const stopped = new Set(); // userIds who answered "stop"

const HELP = [
  '**Developer commands**',
  '`dev find <username>` look up a user ID among members of the bot’s servers',
  '`dev send <userId> <message>` DM that user, signed with your name',
  '`dev lock` end the session',
  `Limits: one message per person per day, ${DAILY_LIMIT} per day in total. The session ends after 10 idle minutes.`,
].join('\n');

const digest = (text) => createHash('sha256').update(text).digest();

/** True when the DM was a developer command or a reply to one, so normal handling must skip it. */
export async function handleDevDm(message, catchUp = false) {
  const { DEV_USER_ID: devId, DEV_PIN: pin } = process.env;
  if (!devId || !pin || pin.length < 6) return false;
  if (message.author.id !== devId) return forwardReply(message, devId);

  const match = message.content.trim().match(/^dev(?:\s+(\S+))?(?:\s+([\s\S]+))?$/i);
  if (!match) return false;
  if (catchUp) return true; // never run a command that was typed while the bot was offline

  const command = (match[1] ?? 'help').toLowerCase();
  const rest = (match[2] ?? '').trim();
  const say = async (content) => {
    await message.author.send({ content, allowedMentions: { parse: [] } });
    return true;
  };
  const now = Date.now();

  if (command === 'unlock') {
    if (lockedUntil > now) return say('Locked after too many wrong PINs. Try again later.');
    if (!timingSafeEqual(digest(rest), digest(pin))) {
      fails += 1;
      if (fails >= MAX_FAILS) {
        fails = 0;
        lockedUntil = now + LOCK_MS;
      }
      return say('Wrong PIN.');
    }
    fails = 0;
    unlockedUntil = now + SESSION_MS;
    return say(`Unlocked. Delete your PIN message.\n\n${HELP}`);
  }

  if (unlockedUntil <= now) return say('Locked. Send `dev unlock <pin>`.');
  unlockedUntil = now + SESSION_MS;

  if (command === 'lock') {
    unlockedUntil = 0;
    return say('Locked.');
  }
  if (command === 'find') return say(await find(message.client, rest));
  if (command === 'send') return say(await send(message, rest));
  return say(HELP);
}

async function find(client, name) {
  const query = name.replace(/^@/, '').toLowerCase();
  if (!query) return 'Usage: `dev find <username>`';
  const found = new Map();
  for (const guild of client.guilds.cache.values()) {
    const members = await guild.members.fetch({ query, limit: 10 }).catch(() => null);
    for (const member of members?.values() ?? []) {
      if (member.user.username.toLowerCase() === query) found.set(member.id, `\`${member.id}\` ${member.user.username} (in ${guild.name})`);
    }
  }
  // Discord's member search also matches nicknames, so only exact usernames are listed.
  return [...found.values()].join('\n') || 'No member with that exact username shares a server with the bot.';
}

async function send(message, args) {
  const match = args.match(/^(\d{17,20})\s+([\s\S]+)$/);
  if (!match) return 'Usage: `dev send <userId> <message>`';
  const [, userId, text] = match;
  if (text.length > 1500) return 'Too long. Max 1500 characters.';
  if (stopped.has(userId)) return 'That person asked to stop. Nothing was sent.';

  const now = Date.now();
  const recent = [...sent.values()].filter((at) => now - at < DAY_MS).length;
  if (now - (sent.get(userId) ?? 0) < DAY_MS) return 'You already messaged that person today. Nothing was sent.';
  if (recent >= DAILY_LIMIT) return 'Daily limit reached. Nothing was sent.';

  try {
    const user = await message.client.users.fetch(userId);
    sent.set(userId, now); // claimed before the await below, so two commands cannot both get through
    const embed = new EmbedBuilder()
      .setColor(COLOR)
      .setAuthor({ name: `${message.author.username} (developer of this bot)`, iconURL: message.author.displayAvatarURL() })
      .setDescription(text)
      .setFooter({ text: 'Your replies here are passed to the developer for 7 days. Reply "stop" to end this.' });
    await user.send({ embeds: [embed], allowedMentions: { parse: [] } });
    return `Sent to ${user.username}.`;
  } catch (err) {
    sent.delete(userId);
    return `Not sent: ${err.message}. The user must share a server with the bot and allow DMs from it.`;
  }
}

/** A recipient's answer goes to the developer. Bot prefix messages and slash commands keep working as usual. */
async function forwardReply(message, devId) {
  const userId = message.author.id;
  if (stopped.has(userId) || Date.now() - (sent.get(userId) ?? 0) >= REPLY_MS) return false;

  const text = message.content.trim();
  const prefix = (process.env.BOT_PREFIX || 'fw').toLowerCase();
  if (text.toLowerCase().split(/\s+/)[0] === prefix) return false;

  const dev = await message.client.users.fetch(devId);
  if (text.toLowerCase() === 'stop') {
    stopped.add(userId);
    await message.author.send('Done. The developer will not message you again through this bot, and your messages are no longer passed on.');
    await dev.send(`${message.author.username} replied \`stop\`.`);
    return true;
  }
  const files = [...message.attachments.values()].map((a) => a.url);
  await dev.send({
    content: `**Reply from ${message.author.username}** (\`${userId}\`):\n${[text, ...files].filter(Boolean).join('\n')}`.slice(0, 2000),
    allowedMentions: { parse: [] },
  });
  await message.author.send('Passed to the developer.');
  return true;
}
