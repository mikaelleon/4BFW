// Settings changes that need checks or side effects, shared by the /setup subcommands and the setup panel.
// Each returns { error } when nothing was changed.
import { ChannelType, PermissionFlagsBits } from 'discord.js';
import * as db from '../db.js';
import { refreshSticky, removeSticky } from './confession.js';
import { ensureOwnerPin } from './owner-pin.js';
import { THREAD_PERMS } from './threads.js';

export const TEXT_TYPES = [ChannelType.GuildText, ChannelType.GuildAnnouncement];
export const NOT_TEXT = 'That is not a text channel in this server.';

/** Why the bot cannot post in this channel, or null when it can. */
export async function postProblem(guild, channel) {
  if (!channel || !TEXT_TYPES.includes(channel.type)) return NOT_TEXT;
  const me = guild.members.me ?? (await guild.members.fetchMe());
  const needed = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks];
  return channel.permissionsFor(me)?.has(needed) ? null : 'I need **View Channel**, **Send Messages** and **Embed Links** in that channel.';
}

/** Set the submissions channel, post the button there and, on the first setup, DM the owner their PIN. */
export async function setSubmissionsChannel(guild, channel) {
  const error = await postProblem(guild, channel);
  if (error) return { error };
  const cfg = await db.getGuild(guild.id);
  if (cfg?.channel_id && cfg.channel_id !== channel.id) await removeSticky(guild);
  await db.updateGuild(guild.id, { channel_id: channel.id });
  await refreshSticky(guild);
  // First setup: make the owner's PIN and DM it to them (sender IDs are only viewable with it, see /sender).
  const pin = await ensureOwnerPin(guild);
  const pinNote =
    pin === 'sent'
      ? '\nThe server owner was sent their private PIN by DM. Sender IDs stay hidden; only the owner can look one up with `/sender`.'
      : pin === 'dm_failed'
        ? '\nI could not DM the server owner a PIN (closed DMs?). They can set one with `/ownerpin` after opening their DMs.'
        : '';
  return {
    message:
      `Submissions channel set to <#${channel.id}> and the button is posted.\n` +
      `Tip: deny **Send Messages** for @everyone in that channel so only the bot posts there.${pinNote}`,
  };
}

/** Turn reply threads on, once the bot has the thread permissions in every channel it posts to. */
export async function enableThreads(guild) {
  const cfg = await db.getGuild(guild.id);
  if (!cfg?.channel_id) return { error: 'Set the submissions channel first.' };
  const me = guild.members.me ?? (await guild.members.fetchMe());
  const ids = [cfg.channel_id, ...(await db.listTagChannels(guild.id)).map((r) => r.channel_id)];
  const lacking = [];
  for (const id of new Set(ids)) {
    const channel = await guild.channels.fetch(id).catch(() => null);
    if (!channel?.permissionsFor(me)?.has(THREAD_PERMS)) lacking.push(`<#${id}>`);
  }
  if (lacking.length) {
    return { error: `I need **Create Public Threads** and **Send Messages in Threads** in ${lacking.join(', ')}. Nothing was changed.` };
  }
  await db.updateGuild(guild.id, { auto_thread: 1 });
  return {
    message:
      'Reply threads are **on**. Each new post gets a thread, and **Reply** posts into it under an alias that stays the same in that thread. Older posts get a thread at their first reply.',
  };
}
