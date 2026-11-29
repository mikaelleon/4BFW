// Developer-only DM commands ("dev ..."). Off unless DEV_USER_ID and DEV_PIN are both set. Anyone else who types them
// gets the normal bot behaviour. Messages are always signed with the developer's name, never anonymous.
// State is in memory: a restart locks the session, forgets reply forwarding and the "stop" list.
import { createHash, timingSafeEqual } from 'node:crypto';
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  LabelBuilder,
  MessageFlags,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';
import { COLOR } from './format.js';

const LOCK_MS = 10 * 60_000;
const MAX_FAILS = 3;
const REPLY_MS = 7 * 24 * 60 * 60_000;
export const DEV_DM_PREFIX = 'devdm'; // button "devdm:reply", modal "devdm:modal"
const STOPPED = 'Done. The developer will not message you again through this bot, and your messages are no longer passed on.';

let unlocked = false;
let lockedUntil = 0;
let fails = 0;
const sent = new Map(); // userId -> time of the last message to them
const stopped = new Set(); // userIds who answered "stop"

const HELP = [
  '**Developer commands**',
  '`dev find <username>` look up a user ID among members of the bot’s servers',
  '`dev send <userId> <message>` DM that user, signed with your name',
  '`dev lock` end the session',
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
    unlocked = true;
    return say(`Unlocked. Delete your PIN message.\n\n${HELP}`);
  }

  if (!unlocked) return say('Locked. Send `dev unlock <pin>`.');

  if (command === 'lock') {
    unlocked = false;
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

  try {
    const user = await message.client.users.fetch(userId);
    const embed = new EmbedBuilder()
      .setColor(COLOR)
      .setAuthor({ name: `${message.author.username} (developer of this bot)`, iconURL: message.author.displayAvatarURL() })
      .setDescription(text)
      .setFooter({ text: 'Replies are passed to the developer for 7 days. Reply "stop" to end this.' });
    const button = new ButtonBuilder().setCustomId(`${DEV_DM_PREFIX}:reply`).setLabel('Reply').setStyle(ButtonStyle.Primary);
    await user.send({ embeds: [embed], components: [new ActionRowBuilder().addComponents(button)], allowedMentions: { parse: [] } });
    sent.set(userId, Date.now());
    return `Sent to ${user.username}.`;
  } catch (err) {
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

  if (text.toLowerCase() === 'stop') {
    await stop(message.client, devId, message.author);
    await message.author.send(STOPPED);
    return true;
  }
  const files = [...message.attachments.values()].map((a) => a.url);
  await passOn(message.client, devId, message.author, [text, ...files].filter(Boolean).join('\n'));
  await message.author.send('Passed to the developer.');
  return true;
}

async function stop(client, devId, user) {
  stopped.add(user.id);
  const dev = await client.users.fetch(devId);
  await dev.send(`${user.username} replied \`stop\`.`);
}

async function passOn(client, devId, user, text) {
  const embed = new EmbedBuilder()
    .setColor(COLOR)
    .setAuthor({ name: `Reply from ${user.username}`, iconURL: user.displayAvatarURL() })
    .setDescription(text.slice(0, 4096) || '(no text)')
    .setFooter({ text: `User ID ${user.id}` });
  const dev = await client.users.fetch(devId);
  await dev.send({ embeds: [embed], allowedMentions: { parse: [] } });
}

/** The "Reply" button under a developer message and its pop-up. The 7 days count from that message, so a restart keeps the button working. */
export async function handleDevDmInteraction(interaction) {
  const devId = process.env.DEV_USER_ID;
  const say = (content) => interaction.reply({ content, flags: MessageFlags.Ephemeral });
  if (!devId || stopped.has(interaction.user.id)) return say('Replies are closed.');
  if (Date.now() - interaction.message.createdTimestamp >= REPLY_MS) return say('This message is older than 7 days, so replies are closed.');

  if (interaction.isButton()) {
    const input = new TextInputBuilder().setCustomId('text').setStyle(TextInputStyle.Paragraph).setMaxLength(1500).setRequired(true);
    const modal = new ModalBuilder()
      .setCustomId(`${DEV_DM_PREFIX}:modal`)
      .setTitle('Reply to the developer')
      .addLabelComponents(new LabelBuilder().setLabel('Your reply').setDescription('Sent with your username.').setTextInputComponent(input));
    return interaction.showModal(modal);
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const text = interaction.fields.getTextInputValue('text').trim();
  if (text.toLowerCase() === 'stop') {
    await stop(interaction.client, devId, interaction.user);
    return interaction.editReply(STOPPED);
  }
  await passOn(interaction.client, devId, interaction.user, text);
  return interaction.editReply('Passed to the developer.');
}
