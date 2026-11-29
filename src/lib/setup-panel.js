// /setup panel: the server settings as dropdowns and buttons (Components V2), a few per page. A choice is saved as soon
// as it is picked and the panel is redrawn. Custom ids carry everything ("panel:<page>:<key>"), so an open panel keeps
// working after a restart. Settings that delete data or need typed text stay on their slash commands.
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelSelectMenuBuilder,
  ContainerBuilder,
  MessageFlags,
  PermissionFlagsBits,
  RoleSelectMenuBuilder,
  StringSelectMenuBuilder,
  TextDisplayBuilder,
} from 'discord.js';
import * as db from '../db.js';
import { COLOR } from './format.js';
import { refreshSticky } from './confession.js';
import { highlightTimers } from './highlights.js';
import { NOT_TEXT, TEXT_TYPES, enableThreads, postProblem, setSubmissionsChannel } from './setup-actions.js';

export const PANEL_PREFIX = 'panel';
const REPOST_KEY = 'repost';

/* ---------- saving ---------- */

/** Save one column and say so. */
const save = (column) => async (guild, value) => {
  await db.updateGuild(guild.id, { [column]: value });
  return {};
};

const fetchChannel = (guild, id) => guild.channels.fetch(id).catch(() => null);

/** An optional channel setting: clearing the menu saves null. */
const saveChannel = (column, check) => async (guild, id) => {
  if (id !== null) {
    const error = await check(guild, await fetchChannel(guild, id));
    if (error) return { error };
  }
  await db.updateGuild(guild.id, { [column]: id });
  return {};
};

const saveRole = (column) => async (guild, id) => {
  if (id !== null) {
    if (!(await guild.roles.fetch(id).catch(() => null))) return { error: 'I could not find that role.' };
    // Every member holds @everyone, so as the moderator role it would let anyone moderate.
    if (id === guild.id && column === 'mod_role_id') return { error: '@everyone cannot be the moderator role.' };
  }
  await db.updateGuild(guild.id, { [column]: id });
  return {};
};

const isText = async (guild, channel) => (channel && TEXT_TYPES.includes(channel.type) ? null : NOT_TEXT);

async function saveHighlightChannel(guild, id) {
  if (id === null) {
    await db.updateGuild(guild.id, { highlight_channel_id: null, highlight_period: 'off' });
    return { message: 'Highlights are off.' };
  }
  const error = await postProblem(guild, await fetchChannel(guild, id));
  if (error) return { error };
  const cfg = await db.getGuild(guild.id);
  const period = cfg.highlight_period && cfg.highlight_period !== 'off' ? cfg.highlight_period : 'daily';
  await db.updateGuild(guild.id, { ...highlightTimers(cfg, period), highlight_channel_id: id, highlight_period: period });
  return {};
}

async function saveHighlightPeriod(guild, period) {
  if (period === 'off') return save('highlight_period')(guild, 'off');
  const cfg = await db.getGuild(guild.id);
  if (!cfg.highlight_channel_id) return { error: 'Pick a highlights channel first.' };
  const error = await postProblem(guild, await fetchChannel(guild, cfg.highlight_channel_id));
  if (error) return { error };
  await db.updateGuild(guild.id, { ...highlightTimers(cfg, period), highlight_period: period });
  return {};
}

async function saveThreads(guild, on) {
  return on ? enableThreads(guild) : save('auto_thread')(guild, 0);
}

async function saveApproval(guild, on) {
  await db.updateGuild(guild.id, { approval_mode: on });
  return {
    message: on
      ? 'Approval is **on**: new posts wait in the mod log until a moderator approves them. Update the rules text if you keep this on, because the guide says posts go up first.'
      : 'Approval is **off**. Posts already waiting keep waiting until you approve or reject them in the mod log.',
  };
}

/* ---------- the settings ---------- */

const channel = (key, label, column, apply, { required = false } = {}) => ({ type: 'channel', key, label, column, apply, required });
const role = (key, label, column) => ({ type: 'role', key, label, column, apply: saveRole(column) });

/** A fixed list of [value, label] choices. `format` labels a saved value that is not in the list. */
const choice = (key, label, column, choices, apply = save(column), { fallback, format = String, numeric = true } = {}) => ({
  type: 'choice', key, label, column, choices, apply, fallback: fallback ?? choices[0][0], format, numeric,
});

const yesNo = (key, label, column, apply = save(column)) => choice(key, label, column, [[1, 'Yes'], [0, 'No']], apply, { fallback: 0 });

/** Number presets: `zero` labels 0, the rest read "5 minutes". */
function amount(key, label, column, values, unit, { zero, fallback = values[0] } = {}) {
  const format = (n) => (n === 0 && zero ? zero : `${n} ${unit}${n === 1 ? '' : 's'}`);
  return choice(key, label, column, values.map((n) => [n, format(n)]), save(column), { fallback, format });
}

export const PAGES = [
  {
    title: 'Channels',
    settings: [
      channel('submissions', 'Where should submissions be posted?', 'channel_id', async (guild, id) => setSubmissionsChannel(guild, await fetchChannel(guild, id)), { required: true }),
      channel('modlog', 'Moderation log channel', 'log_channel_id', saveChannel('log_channel_id', isText)),
      channel('featured', 'Featured channel for well-liked posts', 'featured_channel_id', saveChannel('featured_channel_id', postProblem)),
      amount('threshold', 'Likes (👍) needed to be featured', 'featured_threshold', [3, 5, 10, 15, 20, 25, 50], 'like', { fallback: 5 }),
      channel('hlchannel', 'Highlights channel (most-liked post)', 'highlight_channel_id', saveHighlightChannel),
      choice('hlperiod', 'How often should highlights be posted?', 'highlight_period',
        [['off', 'Off'], ['daily', 'Every day'], ['weekly', 'Every week'], ['both', 'Both']], saveHighlightPeriod, { numeric: false }),
    ],
    footer: 'Send one topic to its own channel with `/setup tagchannel`.',
    repost: true,
  },
  {
    title: 'Roles',
    settings: [
      role('modrole', 'Who can moderate (mod-log buttons and /mod)?', 'mod_role_id'),
      role('guiderole', 'Who receives the guide from /announce?', 'role_id'),
      role('onlinerole', 'Who gets a DM when the bot comes online?', 'online_role_id'),
    ],
    footer: 'Clear a menu to remove that role.',
  },
  {
    title: 'Posting',
    settings: [
      amount('cooldown', 'Cooldown between posts from one person', 'cooldown', [0, 10, 30, 60, 300, 900, 3600], 'second', { zero: 'No cooldown', fallback: 30 }),
      amount('dailycap', 'Most posts per person in 24 hours', 'daily_cap', [0, 1, 3, 5, 10, 20, 50], 'post', { zero: 'No cap' }),
      amount('dup', 'Block reposts of text from the last…', 'dup_hours', [0, 1, 6, 12, 24, 48, 168], 'hour', { zero: 'Allow reposts', fallback: 24 }),
      amount('pollhours', 'How long do polls stay open?', 'poll_hours', [0, 1, 6, 12, 24, 72, 168], 'hour', { zero: 'Until closed' }),
      yesNo('threads', 'Should each post get a reply thread?', 'auto_thread', saveThreads),
      yesNo('welcome', 'DM the guide to new members?', 'welcome_dm'),
    ],
    footer: 'Quiet hours: `/setup quiethours`.',
  },
  {
    title: 'Moderation',
    settings: [
      yesNo('approval', 'Must a moderator approve posts first?', 'approval_mode', saveApproval),
      amount('reports', 'Reports that hide a post for review', 'report_limit', [0, 1, 2, 3, 5, 10], 'report', { zero: 'Never hide', fallback: 3 }),
      amount('warnlimit', 'Warnings before an automatic ban', 'warn_limit', [1, 2, 3, 4, 5, 10], 'warning', { fallback: 3 }),
      amount('warnexpiry', 'When do warnings stop counting?', 'warn_expiry_days', [0, 7, 30, 90, 180, 365], 'day', { zero: 'Never' }),
      amount('selfdelete', 'How long can authors delete their own post?', 'self_delete_minutes', [0, 5, 15, 60, 1440], 'minute', { zero: 'Not allowed' }),
      amount('joindays', 'Time in the server needed before posting', 'min_join_days', [0, 1, 3, 7, 14, 30], 'day', { zero: 'No minimum' }),
      amount('accountdays', 'Discord account age needed to post', 'min_account_days', [0, 7, 30, 90, 180, 365], 'day', { zero: 'No minimum' }),
    ],
    footer: 'Data retention and image cleanup delete data for good, so they are only in `/setup options`.',
  },
  {
    title: 'Auto-filter',
    settings: [
      choice('faction', 'What happens when a post hits the filter?', 'filter_action',
        [['reject', 'Reject the post'], ['hold', 'Hold for a moderator']], save('filter_action'), { numeric: false }),
      yesNo('invites', 'Block Discord invite links?', 'block_invites'),
      yesNo('links', 'Block every link?', 'block_links'),
    ],
    footer: 'Blocked words and patterns: `/filter add`, `/filter list`.',
  },
];

export const FILTER_PAGE = PAGES.findIndex((p) => p.title === 'Auto-filter');

/* ---------- drawing ---------- */

function menuFor(guild, cfg, page, s) {
  const id = `${PANEL_PREFIX}:${page}:${s.key}`;
  const saved = cfg[s.column];
  // A default that no longer exists makes Discord refuse the whole message, so only live ids are preselected.
  if (s.type === 'channel') {
    const menu = new ChannelSelectMenuBuilder().setCustomId(id).setPlaceholder('Not set').setChannelTypes(...TEXT_TYPES)
      .setMinValues(s.required ? 1 : 0).setMaxValues(1);
    if (saved && TEXT_TYPES.includes(guild.channels.cache.get(saved)?.type)) menu.setDefaultChannels(saved);
    return menu;
  }
  if (s.type === 'role') {
    const menu = new RoleSelectMenuBuilder().setCustomId(id).setPlaceholder('Not set').setMinValues(0).setMaxValues(1);
    if (saved && guild.roles.cache.has(saved)) menu.setDefaultRoles(saved);
    return menu;
  }
  const current = saved ?? s.fallback;
  // A value set through the slash command may not be a preset: show it too.
  const choices = s.choices.some(([v]) => v === current) ? s.choices : [...s.choices, [current, s.format(current)]];
  return new StringSelectMenuBuilder()
    .setCustomId(id)
    .addOptions(choices.map(([value, label]) => ({ label, value: String(value), default: value === current })));
}

/** One page of the panel. `notice` is the result of the last change. */
export async function panelPayload(guild, page = 0, notice = null) {
  const index = PAGES[page] ? page : 0;
  const { title, settings, footer, repost } = PAGES[index];
  const cfg = (await db.getGuild(guild.id)) ?? (await db.updateGuild(guild.id, {}));
  const text = (content) => new TextDisplayBuilder().setContent(content);

  const box = new ContainerBuilder()
    .setAccentColor(COLOR)
    .addTextDisplayComponents(text(`### ${title}  ·  page ${index + 1} of ${PAGES.length}`));
  for (const s of settings) {
    box.addTextDisplayComponents(text(s.label));
    box.addActionRowComponents(new ActionRowBuilder().addComponents(menuFor(guild, cfg, index, s)));
  }
  box.addTextDisplayComponents(text(`-# ${footer} Choices save as soon as you pick them.`));
  if (repost) {
    box.addActionRowComponents(
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`${PANEL_PREFIX}:${index}:${REPOST_KEY}`).setLabel('Repost button message')
          .setStyle(ButtonStyle.Secondary).setDisabled(!cfg.channel_id),
      ),
    );
  }

  // The two nav buttons need different ids, even when one of them is off.
  const nav = (key, label, target) =>
    new ButtonBuilder()
      .setCustomId(`${PANEL_PREFIX}:${target}:${key}`)
      .setLabel(label)
      .setStyle(ButtonStyle.Primary)
      .setDisabled(!PAGES[target]);

  return {
    flags: MessageFlags.IsComponentsV2,
    components: [
      ...(notice ? [text(notice.slice(0, 1500))] : []),
      box,
      new ActionRowBuilder().addComponents(nav('prev', 'Previous page', index - 1), nav('next', 'Next page', index + 1)),
    ],
    allowedMentions: { parse: [] },
  };
}

/* ---------- clicks ---------- */

/** A button or menu on the panel. */
export async function handlePanelComponent(interaction) {
  // Checked on every click: the permission may be gone since the panel was opened.
  if (!interaction.inGuild() || !interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
    return interaction.reply({ content: 'You need the **Manage Server** permission for this.', flags: MessageFlags.Ephemeral });
  }
  await interaction.deferUpdate();
  const [, pageText, key] = interaction.customId.split(':');
  const page = Number(pageText);
  const guild = interaction.guild ?? (await interaction.client.guilds.fetch(interaction.guildId));
  await db.updateGuild(guild.id, {}); // make sure the server has a settings row

  let notice = null;
  if (key === REPOST_KEY) {
    await refreshSticky(guild);
    notice = 'Button message reposted.';
  } else if (key !== 'prev' && key !== 'next') {
    const setting = PAGES[page]?.settings.find((s) => s.key === key);
    if (!setting) {
      notice = 'That setting has changed. Run `/setup panel` again.';
    } else {
      const picked = interaction.values[0] ?? null;
      const value = setting.type === 'choice' && setting.numeric ? Number(picked) : picked;
      const result = await setting.apply(guild, value);
      notice = result.error ? `⚠️ ${result.error}` : `✅ ${result.message ?? 'Saved.'}`;
    }
  }
  return interaction.editReply(await panelPayload(guild, page, notice));
}
