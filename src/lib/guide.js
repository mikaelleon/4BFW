import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, StringSelectMenuBuilder } from 'discord.js';
import * as db from '../db.js';
import { COLOR, formatDateTime, prefix } from './format.js';
import { CONCERNS_ANCHOR, legalUrl } from './legal.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const running = new Set();

export const GUIDE_PREFIX = 'guide';

/** A zero-width space: Discord refuses empty field names and values. */
const BLANK = String.fromCharCode(0x200b);

function overviewPage() {
  const url = legalUrl();
  // Without a public address there is no web page to link to.
  const links = url
    ? [
        `[Terms of Service](${url}#terms)`,
        `[Privacy Policy](${url}#privacy)`,
        `[General FAQs](${url}#faq)`,
        `[Inquiries and Concerns](${url}#${CONCERNS_ANCHOR})`,
        '[Discord Community Guidelines](https://discord.com/guidelines)',
      ]
    : [];
  const description = [
    '**STFW** · *noun* `/ˌɛs-ti-ɛf-ˈdʌbəl-ju/`',
    '> ***S**erver **T**houghts **F**reedom **W**all*; an anonymous outlet for unfiltered thoughts and confessions.',
    "*When you're told to STFU, let the wall do the talking instead.*",
    '',
    'Many people have something to say but hesitate to say it openly, and this wall lets them say it without their name attached. Whether it is a confession or a shoutout, you are welcome to share it here.',
  ].join('\n');
  // Two inline fields make two columns. The second one has a blank name so only one "Links" heading shows.
  const half = Math.ceil(links.length / 2);
  const column = (name, items) => ({ name, value: items.map((link) => `- ${link}`).join('\n'), inline: true });
  const fields = links.length ? [column('Links', links.slice(0, half)), column(BLANK, links.slice(half))] : [];
  return { description, fields };
}

/** The ways to use the bot, one per dropdown option. */
function howToItems({ cfg }) {
  const where = cfg?.channel_id ? `<#${cfg.channel_id}>` : 'the submissions channel';
  const p = prefix();
  return [
    { key: 'slash', title: 'Slash command', summary: 'Post with /fw', points: [
      'Type `/fw` in any channel of the server, or in the bot’s DMs.',
      'Fill in the message field. Optional: `topic`, `image`, or `poll` (`yes/no`, or options split by `|`).',
      'Only you will see the reply.',
    ] },
    { key: 'button', title: 'Button', summary: 'Post from the submissions channel', points: [
      `Press **Write a Submission** at the bottom of ${where}.`,
      'Type your post in the pop-up. Optional: pick a topic, upload an image, or write poll options (`yes/no`, or one per line).',
    ] },
    { key: 'dm', title: 'Direct message', summary: 'Post by messaging the bot', points: [
      `DM the bot with \`${p} <your message>\`.`,
      'You can attach an image to include it in your post.',
      `Add a topic with \`${p} #memes <message>\`, a content warning with \`${p} cw: label | <message>\`, or a poll with \`${p} poll: Question? | A | B\` (leave out the options for yes/no).`,
      `\`${p} notify off\` stops reply DMs. \`${p} preview on\` shows your post and asks before it goes up.`,
      'If you share more than one server with the bot, it will ask which one to post to. Pick the right server before confirming.',
    ] },
    { key: 'reply', title: 'Replying', summary: 'Answer a post anonymously', points: [
      'Press Reply under any post, or type its number, like `#012`, and it turns into a link.',
      'The author gets a DM saying someone replied to their post.',
      'With reply threads, you keep one alias (like Anon 2) inside a thread, so your replies there can be told apart from others’.',
      'Replying to your own post, you can choose to show as **OP**. It is off unless you pick it.',
      'If posting is paused, you may be asked whether to **Post later**. Nothing is saved unless you agree.',
    ] },
    { key: 'react', title: 'Reacting and voting', summary: 'Likes, polls and featured posts', points: [
      'Tap 👍 👎 under a post. One reaction each, tap again to take it back.',
      'On a poll, tap ✅ ❌ or a number to vote. Votes are anonymous.',
      'A poll closes at its end time, or when its author presses Close poll. Results are posted under it.',
      'Posts that collect enough likes may be featured in a special channel.',
    ] },
    { key: 'report', title: 'Reporting', summary: 'Flag a post that breaks the rules', points: [
      'Press Report under a post that breaks the rules. Reports are anonymous.',
      'Enough reports hide the post until a moderator reviews it.',
    ] },
  ];
}

// The server's official rules, as [title, points].
const RULES = [
  [`Freedom of expression`, [
    `Every member is free to share confessions, opinions, and experiences through this bot.`,
    `Speak honestly, but remember that freedom of speech comes with responsibility.`,
  ]],
  [`Welcome content`, [
    `Confessions, crushes, shoutouts, thoughts, questions, and appreciation posts are all encouraged.`,
    `Honest feedback about community life is also welcome.`,
  ]],
  [`Respect for others`, [
    `Harassment, hate speech, bullying, threats, and discriminatory attacks are __not allowed.__`,
    `This includes naming someone to shame or humiliate them, and it applies equally to members, moderators, administrators, and any other identifiable person.`,
  ]],
  [`Safe content`, [
    `Explicit, illegal, or dangerous content is __not allowed.__`,
    `Anything that puts a person's safety or privacy at risk is also prohibited.`,
  ]],
  [`No spam`, [
    `Spam, advertisements, and repeated duplicate posts are __not allowed.__`,
    `Submit your confession once.`,
  ]],
  [`Criticizing people in responsible roles`, [
    `You may voice opinions, experiences, and concerns about how people in positions of responsibility carry out their roles.`,
    `Constructive criticism and strongly worded negative feedback are allowed even when the person is identified, as long as the post stays on matters relevant to that role.`,
  ]],
  [`Serious allegations`, [
    `Serious claims must be presented responsibly and truthfully.`,
    `Posts that raise concerns about potentially defamatory statements may be reviewed.`,
  ]],
  [`Moderation`, [
    `Posts are moderated after they are posted, based on their content and context.`,
    `Posts that violate these guidelines may be deleted, and their authors may be __warned or banned__ from posting without prior notice.`,
  ]],
  [`Responsibility and liability`, [
    `Each user is solely responsible for what they submit, and opinions in posts belong to their authors, not the page, its admins, or EON Development.`,
    `EON Development will not be liable for any conflict, dispute, or damage that arises from submitted content.`,
  ]],
  [`Acceptance of rules`, [
    `Submitting a confession means you have read and agreed to these guidelines.`,
    `The admins may update these rules at any time, so please review them regularly.`,
  ]],
];

/** How to Use: a prompt until a way is picked from the dropdown, then that way's own embed. */
function howToPage(items, method) {
  const item = items.find((i) => i.key === method);
  if (!item) return { title: 'How to Use', description: 'Pick a way to use the bot from the menu below.' };
  return { title: item.title, description: item.points.map((p) => `- ${p}`).join('\n') };
}

/** Each rule is an inline field. A full-width blank field after every pair keeps them in two columns. */
function rulesPage() {
  const fields = RULES.flatMap(([title, points], i) => [
    { name: `\`  ${i + 1}  \` ︲ ${title}`, value: `— ${points.join(' ')}`, inline: true },
    ...(i % 2 && i < RULES.length - 1 ? [{ name: BLANK, value: BLANK }] : []),
  ]);
  return { title: 'Rules', fields };
}

const SECTIONS = [
  { key: 'overview', label: 'Overview' },
  { key: 'how', label: 'How to Use' },
  { key: 'rules', label: 'Rules' },
];
export const RULES_SECTION = 'rules'; // where the "Read the rules" button in warning DMs lands
export const METHOD_ID = 'method'; // the How to Use dropdown: "guide:<guildId>:method"

// Guides sent before the named buttons carry page numbers.
const OLD_PAGES = ['overview', 'how', 'how', 'rules', 'rules'];

/** The section buttons; the one being read is highlighted and off. */
function navRow(guildId, section) {
  return new ActionRowBuilder().addComponents(
    SECTIONS.map(({ key, label }) =>
      new ButtonBuilder()
        .setCustomId(`${GUIDE_PREFIX}:${guildId}:${key}`)
        .setLabel(label)
        .setStyle(key === section ? ButtonStyle.Primary : ButtonStyle.Secondary)
        .setDisabled(key === section),
    ),
  );
}

function methodRow(guildId, items, method) {
  return new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(`${GUIDE_PREFIX}:${guildId}:${METHOD_ID}`)
      .setPlaceholder('Choose a way to use the bot')
      .addOptions(items.map((i) => ({ label: i.title, description: i.summary, value: i.key, default: i.key === method }))),
  );
}

/** One section of the guide (overview, how to use, rules) plus its controls. `method` is the How to Use choice. */
export async function guidePayload(guild, section = 'overview', method = null) {
  const wanted = OLD_PAGES[section] ?? section;
  const key = SECTIONS.some((s) => s.key === wanted) ? wanted : 'overview';
  const items = howToItems({ cfg: await db.getGuild(guild.id) });
  const page = key === 'how' ? howToPage(items, method) : key === 'rules' ? rulesPage() : overviewPage();
  // No author line or server icon: the guide does not show which server it came from.
  const embed = new EmbedBuilder({ ...page, color: COLOR }).setFooter({ text: `brought to you by STFW • ${formatDateTime()}` });
  const menus = key === 'how' ? [methodRow(guild.id, items, method)] : [];
  return { embeds: [embed], components: [...menus, navRow(guild.id, key)] };
}

export async function dmGuide(user, guild) {
  await user.send(await guidePayload(guild));
}

const ONLINE_COOLDOWN_MS = 30 * 60_000;

/**
 * Called when the bot starts: DM an "online" embed to every human with the server's online-notice role.
 * Skipped if one went out in the last 30 minutes, so repeated restarts do not spam people.
 */
export async function notifyOnline(guild) {
  const cfg = await db.getGuild(guild.id);
  if (!cfg?.online_role_id || !cfg.channel_id) return;
  if (cfg.online_notified_at && Date.now() - cfg.online_notified_at < ONLINE_COOLDOWN_MS) return;
  await db.updateGuild(guild.id, { online_notified_at: Date.now() });

  const embed = new EmbedBuilder()
    .setColor(COLOR)
    .setTitle('STFW is back online')
    .setDescription(`Submissions are open again in <#${cfg.channel_id}>. Use \`/fw\` or DM me \`${prefix()} <message>\`.`)
    .setFooter({ text: `STFW • ${formatDateTime()}` });

  const members = await guild.members.fetch();
  const targets = members.filter((m) => !m.user.bot && m.roles.cache.has(cfg.online_role_id));
  for (const member of targets.values()) {
    try {
      await member.user.send({ embeds: [embed] });
    } catch (err) {
      if (err?.code === 40003) await sleep(30_000); // opening DMs too fast
    }
    await sleep(1500);
  }
}

export function isBroadcasting(guildId) {
  return running.has(guildId);
}

/**
 * DM the guide to every human member (optionally only those with `role`).
 * Slow on purpose: mass-DMing quickly gets bots rate limited or flagged.
 */
export async function broadcastGuide(guild, role) {
  running.add(guild.id);
  const stats = { sent: 0, failed: 0 };
  try {
    const members = await guild.members.fetch();
    const targets = members.filter((m) => !m.user.bot && (!role || m.roles.cache.has(role.id)));
    for (const member of targets.values()) {
      try {
        await dmGuide(member.user, guild);
        stats.sent++;
      } catch (err) {
        if (err?.code === 40003) await sleep(30_000); // opening DMs too fast
        stats.failed++;
      }
      await sleep(1500);
    }
    stats.total = targets.size;
  } finally {
    running.delete(guild.id);
  }
  return stats;
}
