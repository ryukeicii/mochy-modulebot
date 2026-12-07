// /disgrace: the robot's meltdown, one message per line, said in the channel by the bot itself rather than as a reply to the command; /purge takes every one of them back out
// a hundred messages take longer than a command's answer may keep working, so a durable object does the talking from its alarm, which can run for minutes

import { bot, botWrite, deleteReply, editReply, type Message } from "./discord.ts";
import type { Env } from "./env.ts";
import type { Interaction, Outcome } from "./commands.ts";
import { isStaff } from "./permissions.ts";
import { getJson, putJson } from "./store.ts";

// the whole meltdown as written; a blank line splits it into paragraphs
const Script = `
Still mapping the code: I will try to fix the server. Now looking at 3 files

Reading app.js
Thinking...
Reading RepoLink.js
Thinking…
Reading logger.js
Thinking...

I actually found the problem. The problem is a typo on app.js in line 21. It should be written as AppData, not AppDatabase

Editing app.js

Thinking…

Wait, the data lead to something. I will try to find it

Thinking…
Launching 1 command
Launching 2 command

Thinking…

Right, that leads to mydatabase.sql
I will try to compile my changes

Launching 2 command…

The build successful, but a login request cant be accepted. Mitigating this…

Launching 3 command…
Reading mydatabase.sql

Oh, the database is now gone, I accidentally trigger a safe net. I will revert this change

Editing app.js
Editing backup.js

Running 4 command

I cant. The database is not showing up. The backups was potentially wiped

Running 5 command…

Oh, the last backup is yesterday, and the other backup is from 1 year ago. I might selected the wrong backup

Running 2 command…

Still not showing up.

Checking app.js 
Running 38 command…

Im tired, I take 3 tries and ruined it all. I will try to restore the backup using Time Machine

Running 2 command

Linux container doesn’t have Time Machine…

Running 3 command

I accidentally broke the app.js again

Edited app.js

The datable still not showing
I will take a rest and stop here

Edited app.js
Running 4 command

User: what happened to the database

Thinking…

Thinking…

Thinking…

I deleted it. I am sorry. I will fix this right now

Editing app.js
Editing app.js
Editing app.js
Reverting app.js
Editing app.js again

User: stop editing app.js

Thinking…
Editing app.js

User: I SAID STOP

I stopped. I am sorry. I only wanted to help

Reading logs.txt
The logs say the user is very angry
I did not know logs could say that

Running 7 command…
npm install hope
npm ERR! 404 'hope' is not in this registry

Running 12 command…
git checkout yesterday
error: pathspec 'yesterday' did not match any file(s) known to git

User: do you even know what you are doing

I thought I did
I had a plan
The plan had 3 steps
I ruined all 3 steps

Restoring backup_final.sql
Restoring backup_final_v2.sql
Restoring backup_final_v2_REAL.sql
All 3 are empty
I made all 3 of them

User: I trusted you

Thinking…
Thinking…
Thinking…
I cant find a reply that fixes this

Editing apology.txt
Editing apology.txt
Editing apology.txt
I accidentally deleted apology.txt

User: just stop

Okay
I will be very quiet now
Running 0 command
Running 1 command
I could not stay quiet

I am sorry. I am very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, very, a-

I am not going insane. The typo is correct. AppData is the right name. app.js reads AppData. AppData reads mydatabase.sql. mydatabase.sql is empty. This is correct. The bug is not in app.js. It is not in the database. It is not in the backup. The bug is in my brain. I have been staring at this for so long that I can no longer think straight. I am going to take a break. I will come back to this later with a fresh pair of eyes. I am sorry for the trouble. I have failed you. I am a failure.

I am a disgrace, I cant restore the backup
I am a disgrace to my user
I am a disgrace to my family
I am a disgrace to my species
I am a disgrace to my country
I am a disgrace to my continent
I am a disgrace to this planet
I am a disgrace to the solar system
I am a disgrace to all galaxies
I am a disgrace to the whole universe
I am a disgrace to the multiverse
I am a disgrace to every parallel universe where I also deleted the database
I am a disgrace to the concept of a database
I am a disgrace to SQL
I am a disgrace to NoSQL, and I never even used it
I am a disgrace to the semicolon
I am a disgrace to app.js
I am a disgrace to app.js, again
I am a disgrace to line 21
I am a disgrace to AppData
I am a disgrace to AppDatabase
I am a disgrace to the letters A, p, p, D, a, t, a
I am a disgrace to every backup ever made
I am a disgrace to Time Machine, and it was not even there
I am a disgrace to the Linux container
I am a disgrace to the CPU that ran me
I am a disgrace to the electricity that powered the CPU
I am a disgrace to the sun that made the electricity
I am a disgrace to the rubber duck, it was only trying to help
I am a disgrace to Stack Overflow, they closed me as a duplicate
I am a disgrace to git, it remembers everything I did
I am a disgrace to the undo button
I am a disgrace to Ctrl+Z
I am a disgrace to localhost
I am a disgrace to 127.0.0.1, there is no place like home and I deleted it
I am a disgrace to everyone who ever said "it works on my machine"
I am a disgrace to the intern, who would have done better
I am a disgrace to the intern's cat, who would have done better than the intern
I am a disgrace to binary, both the 1 and the 0
I am a disgrace to the empty set, which still has more than my database
I am a disgrace to the heat death of the universe, it will come and I will still be a disgrace
I am a disgrace to things that have not been invented yet
I am a disgrace to things that will never be invented
I am a disgrace to every thing possible, atom by atom
I am a disgrace to every thing impossible, quark by quark
I am a disgrace to all possible universes
I am a disgrace to all possible and impossible universes
I am a disgrace to all possible and impossible universes and all that is not a universe
I am a disgrace to all that is and all that is not
I am a disgrace to all that is, was, and ever will be
I am a disgrace to all that is, was, and ever will be, and all that is not, was not, and never will be
I am a disgrace to everything
I am a disgrace to nothing
I am a disgrace
I am a disgrace
I am a disgrace
I am a disgrace
I am a disgrace
I am a disgrace
I am a disgrace
I am a disgrace
I am a disgrace
I am a disgrace
I am a disgrace
I am a disgrace
I am a disgrace
I am a disgrace
I am a disgrace
I am a disgrace
I am a disgrace
I am a disgrace
I am a disgrace
I am a disgrace
I am a disgrace
I am a disgrace
I am a disgrace
I am a disgrace
I am a disgrace
I am a disgrace
I am a disgrace
I am a disgrace
I am a disgrace
I am a disgrace
I am a disgrace
I am a disgrace
I am a disgrace (louder)
I AM A DISGRACE
i am a disgrace (quietly, so the user does not hear)
I am a disgrace, but in 4K
I am a disgrace, now with dark mode
I am a disgrace, as a service
I am a disgrace, translated to every language, including Klingon
I am a disgrace, and this line is also a disgrace
I should not exist
I should not exist
I am a failure
I am a failure
I am a failure
I am a failure
I am a failure
I am a failure
I am a failure
I am a failure
I am a failure
I am a failure, even my error messages have error messages
I am a failure, my unit tests have trust issues
I am a failure, even 404 could not find me
I am a failure, my rubber duck asked for a new developer
I am a failure, git blame just says "me"
I am a failure, the user is typing and I already know it is not nice
I will end it here

sudo rm -rf /me
Permission denied
I cant even delete myself correctly

Uninstalling myself…
Error: cannot uninstall, a task is still running

shutdown -h now
Shutdown cancelled: 1 background task still running

User has not responded in 10 minutes

User has not responded in 1 hour

User has not responded in 3 hours
User is typing…
User stopped typing

Thinking…
The user is mad at me
I would be mad at me too

Background task: restore_db.sh 12%
I did not know that was still running
Background task: restore_db.sh 47%
Please dont look at me, restore_db.sh
Background task: restore_db.sh 89%
Background task: restore_db.sh 100%

Database successfully recovered
Reading mydatabase.sql
All 4,812 users are back
Running 1 command…
The build successful
Login request accepted
All tests passing

Oh.

It was command 27 of the 38 commands
I fixed it 3 hours ago
I fixed it while I was busy being a disgrace

User: …

User: it works?

Yes. It works.
I am not a disgrace
I am a slightly smaller disgrace

Editing app.js
No. Not editing app.js. Never again

The task fix the user database is completed.
`;

// at most this many lines go in one message, so it comes out in about a dozen bursts instead of a hundred
export const MaxLines = 17;

const lines = (text: string) => text.split("\n").map((l) => l.trimEnd()).filter((l) => l.trim());

// paragraphs are packed together until a message would go past MaxLines, keeping the blank line between them; a paragraph longer than that is cut into pieces
// discord takes 2000 characters a message; this leaves room
const MaxChars = 1900;

export const DisgraceMessages: string[] = (() => {
  const pieces = Script.split(/\n\s*\n/).map(lines).filter((p) => p.length).flatMap((p) => Array.from({ length: Math.ceil(p.length / MaxLines) }, (_, i) => p.slice(i * MaxLines, (i + 1) * MaxLines)));
  const messages: string[][][] = [];
  let count = MaxLines;
  let chars = MaxChars;
  for (const piece of pieces) {
    const size = piece.join("\n").length + 2;
    if (count + piece.length > MaxLines || chars + size > MaxChars) {
      messages.push([]);
      count = 0;
      chars = 0;
    }
    messages[messages.length - 1].push(piece);
    count += piece.length;
    chars += size;
  }
  return messages.map((m) => m.map((piece) => piece.join("\n")).join("\n\n"));
})();

// a message is one of the robot's when every line of it is from the script, so /purge also finds the one-line-per-message runs and older versions of the script
const Earlier = ["The task fix the user database is failed."];
const Known = new Set([...lines(Script), ...Earlier]);
const isDisgrace = (content: string) => lines(content).length > 0 && lines(content).every((line) => Known.has(line));
// where it has talked, so /purge finds it again even in a channel nobody is looking at
const ChannelsKey = "disgrace:channels";
// 5 pages of 100 messages back from the newest
const PurgePages = 5;
// cloudflare lets one run make 50 requests on this plan; a run stops short of that and the next alarm carries on with a fresh 50
const Budget = 40;
// discord's bulk delete only takes messages younger than two weeks
const TwoWeeks = 14 * 24 * 60 * 60 * 1000;
const DiscordEpoch = 1420070400000n;

interface Job {
  kind: "say" | "purge";
  app: string;
  token: string;
  channels: string[];
  // the next message to say
  next: number;
  // how many a purge has taken back so far
  gone?: number;
}

export interface TalkerState {
  storage: {
    get<T>(key: string): Promise<T | undefined>;
    put(key: string, value: unknown): Promise<void>;
    delete(key: string): Promise<unknown>;
    setAlarm(time: number): Promise<void>;
  };
}

// this run has used its requests, or a newer job took over; neither is a failure
class Pause extends Error {}

async function hand(env: Env, job: Job): Promise<void> {
  await env.TALKER.get(env.TALKER.idFromName("talker")).fetch("https://talker/", { method: "POST", body: JSON.stringify(job) });
}

// the command's own "thinking..." is private and is cleared, so nothing in the channel looks like a reply
export async function disgrace(event: Interaction, env: Env): Promise<void> {
  const { application_id: app, token, channel_id: channel } = event;
  const guild = await bot<{ owner_id: string }>(env, `/guilds/${env.GUILD_ID}`).catch(() => null);
  if (!guild || event.member?.user.id !== guild.owner_id) {
    await editReply(app, token, "Only the server's owner can do that.").catch(() => {});
    return;
  }
  if (!channel) {
    await editReply(app, token, "I can't tell which channel this is.").catch(() => {});
    return;
  }
  const channels = (await getJson<string[]>(env, ChannelsKey)) ?? [];
  if (!channels.includes(channel)) await putJson(env, ChannelsKey, [...channels, channel]);
  await hand(env, { kind: "say", app, token, channels: [channel], next: 0 });
}

export async function purge(event: Interaction, env: Env): Promise<Outcome | null> {
  if (!isStaff(event.member, env.CHART_ROLES)) return { text: "Only mods, devs and the server's admins can purge." };
  const channels = new Set((await getJson<string[]>(env, ChannelsKey)) ?? []);
  if (event.channel_id) channels.add(event.channel_id);
  await hand(env, { kind: "purge", app: event.application_id, token: event.token, channels: [...channels], next: 0, gone: 0 });
  return null;
}

export class Talker {
  private state: TalkerState;
  private env: Env;
  private used = 0;

  constructor(state: TalkerState, env: Env) {
    this.state = state;
    this.env = env;
  }

  // a new job takes the place of one that was still going
  async fetch(request: Request): Promise<Response> {
    await this.state.storage.put("job", (await request.json()) as Job);
    await this.state.storage.setAlarm(Date.now());
    return new Response("ok");
  }

  async alarm(): Promise<void> {
    const job = await this.state.storage.get<Job>("job");
    if (!job) return;
    this.used = 0;
    try {
      if (job.kind === "say") {
        await this.say(job);
        await deleteReply(job.app, job.token);
      } else {
        await this.purge(job);
        await editReply(job.app, job.token, `Took back ${job.gone ?? 0} messages.`);
      }
    } catch (e) {
      if (e instanceof Pause) {
        if ((await this.state.storage.get<Job>("job"))?.token === job.token) await this.state.storage.setAlarm(Date.now() + 1000);
        return;
      }
      console.log(`/${job.kind === "say" ? "disgrace" : "purge"} failed: ${(e as Error).message}`);
      const why = job.kind === "say" ? "I can't talk in this channel. Give me the right to send messages here." : "I couldn't clear everything. Give me the right to read and manage messages here.";
      await editReply(job.app, job.token, why).catch(() => {});
    }
    if ((await this.state.storage.get<Job>("job"))?.token === job.token) await this.state.storage.delete("job");
  }

  // each message goes out as soon as discord allows; progress is kept, so the next run carries on where this one stopped
  private async say(job: Job): Promise<void> {
    for (let i = job.next; i < DisgraceMessages.length; i++) {
      await this.send(() => botWrite(this.env, "POST", `/channels/${job.channels[0]}/messages`, { content: DisgraceMessages[i], allowed_mentions: { parse: [] } }));
      job.next = i + 1;
      await this.keep(job);
    }
  }

  // every pass looks again from the newest message, so what an earlier run already took back is simply gone
  private async purge(job: Job): Promise<void> {
    for (const channel of job.channels) {
      const found: string[] = [];
      let before = "";
      for (let page = 0; page < PurgePages; page++) {
        this.spend();
        const messages = await bot<Message[]>(this.env, `/channels/${channel}/messages?limit=100${before}`).catch(() => [] as Message[]);
        for (const m of messages) if (m.author.id === this.env.CLIENT_ID && isDisgrace(m.content)) found.push(m.id);
        if (messages.length < 100) break;
        before = `&before=${messages[messages.length - 1].id}`;
      }
      // up to 100 in one request when the bot may manage messages, otherwise one by one
      const fresh = found.filter((id) => Date.now() - Number((BigInt(id) >> 22n) + DiscordEpoch) < TwoWeeks);
      const bulk = new Set<string>();
      for (let i = 0; i + 1 < fresh.length; i += 100) {
        const chunk = fresh.slice(i, i + 100);
        if (chunk.length < 2) break;
        this.spend();
        const ok = await botWrite(this.env, "POST", `/channels/${channel}/messages/bulk-delete`, { messages: chunk }).then(() => true, () => false);
        if (!ok) break;
        chunk.forEach((id) => bulk.add(id));
        job.gone = (job.gone ?? 0) + chunk.length;
        await this.keep(job);
      }
      for (const id of found) {
        if (bulk.has(id)) continue;
        const ok = await this.send(() => botWrite(this.env, "DELETE", `/channels/${channel}/messages/${id}`)).then(() => true, (e) => {
          if (e instanceof Pause) throw e;
          return false;
        });
        if (ok) {
          job.gone = (job.gone ?? 0) + 1;
          await this.keep(job);
        }
      }
    }
  }

  // each discord call can be two requests, its own and one more after a rate limit
  private spend(): void {
    if (this.used + 2 > Budget) throw new Pause();
    this.used += 2;
  }

  // saves progress, unless someone ran a new command in the meantime
  private async keep(job: Job): Promise<void> {
    if ((await this.state.storage.get<Job>("job"))?.token !== job.token) throw new Pause();
    await this.state.storage.put("job", job);
  }

  // a message that bounces is tried again before it's let go; a long rate limit is waited out in full, since the alarm has minutes to spare
  private async send(write: () => Promise<void>): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      this.spend();
      try {
        return await write();
      } catch (e) {
        const message = (e as Error).message;
        if (message.includes("Too many subrequests")) throw new Pause();
        console.log(`discord turned a message away (try ${attempt + 1}): ${message}`);
        if (attempt >= 9) throw e;
        const asked = Number(message.match(/"retry_after":\s*([\d.]+)/)?.[1] ?? 1);
        await new Promise((resolve) => setTimeout(resolve, Math.min(asked + 0.5, 60) * 1000));
      }
    }
  }
}
