import { describe, expect, it, type TestContext } from "vitest";
import {
  CTRL_D,
  DOWN,
  ENTER,
  messageText,
  type SessionEntry,
  startTerminalHome,
  type TerminalHome,
  until,
} from "../support/terminal/terminal-app.js";

const READY = "OpenCandle ready";
const ATTACHED = "Connected to the active OpenCandle session";

describe.skipIf(process.platform !== "linux").concurrent("terminal app", () => {
  it("keeps every chat with one writer, from first run through /new and /resume", async (context) => {
    const home = await openHome(context);

    // First run: connect Google, change to OpenAI, chat, quit.
    let owner = home.start();
    await owner.sees("connect one AI model");
    owner.press(DOWN);
    owner.press(ENTER);
    await owner.sees("OpenAI API");
    owner.press(ENTER);
    await owner.sees("Paste your Google Gemini API key");
    await owner.say("test-key");
    await owner.sees("Model selected: google/gemini-2.5-flash");
    await owner.sees("Welcome to OpenCandle. I'm your AI copilot");
    owner.mark();
    await owner.say("/setup");
    await owner.sees("Change the OpenCandle AI model connection");
    owner.press(DOWN);
    owner.press(ENTER);
    await owner.sees("OpenAI API");
    owner.press(DOWN);
    owner.press(ENTER);
    await owner.sees("Paste your OpenAI API key");
    await owner.say("test-key");
    await owner.sees("OpenCandle setup complete.");
    await owner.say("first question");
    await owner.sees("Reply(first question)");
    await owner.say("/quit");
    expect(await owner.ended()).toBe(0);
    expect(home.locks()).toEqual([]);

    // The next start resumes that chat.
    owner = home.start();
    await owner.sees(READY);
    await owner.sees("Reply(first question)");
    const [firstChat] = home.chats();

    // The lock follows /new, so a second terminal attaches to the new chat.
    await owner.say("/new");
    await owner.sees("New session started");
    expect(home.locks()).toMatchObject([{ lock: { pid: owner.pid() } }]);
    expect(home.locks()[0].chat).not.toBe(firstChat);
    await owner.say("second question");
    await owner.sees("Reply(second question)");
    // The model chosen in /setup outlives the chat it was chosen in.
    expect(home.modelServer.requests.at(-1)?.model).toBe("gpt-6-luna");
    const [, secondChat] = home.chats();
    const second = home.start();
    await second.sees(ATTACHED);
    await second.say("third question");
    await second.sees("Reply(third question)");
    await owner.sees("Reply(third question)");
    await owner.say("fourth question");
    await owner.sees("Reply(fourth question)");
    expect(questionsOnOneThread(home.entries(secondChat))).toEqual([
      "second question",
      "third question",
      "fourth question",
    ]);

    // An attached terminal is told when its owner moves to another chat.
    await owner.say("/new");
    await until(() => home.locks()[0].chat !== secondChat, "the lock to follow /new");
    await second.say("lost question");
    await second.sees("moved to a different chat");
    expect(await second.ended()).toBe(1);
    expect(home.modelServer.requests.map((request) => JSON.stringify(request))).not.toContainEqual(
      expect.stringContaining("lost question"),
    );

    // Another terminal takes over the chat that was left; the first cannot resume it meanwhile.
    const third = home.start();
    await third.sees(READY);
    owner.mark();
    await owner.say("/resume");
    await owner.sees("Resume Session");
    await owner.sees("Chat about the second question");
    owner.press(ENTER);
    await owner.sees("open in another OpenCandle window");
    expect(home.locks().find(({ chat }) => chat === secondChat)?.lock.pid).toBe(third.pid());
    await owner.say("fifth question");
    await owner.sees("Reply(fifth question)");
    expect(questionsOnOneThread(home.entries(home.chats()[2]))).toEqual(["fifth question"]);

    owner.press(CTRL_D);
    third.press(CTRL_D);
    expect(await Promise.all([owner.ended(), third.ended()])).toEqual([0, 0]);
    expect(home.locks()).toEqual([]);
  });

  it("recovers a killed terminal's chat at once, for only one of two new terminals", async (context) => {
    const home = await openHome(context, { connected: true });
    const killed = home.start();
    await killed.sees("Welcome to OpenCandle. I'm your AI copilot");
    await killed.say("first question");
    await killed.sees("Reply(first question)");
    process.kill(killed.pid(), "SIGKILL");
    await killed.ended();
    expect(home.locks()).toHaveLength(1);

    const rivals = [home.start(), home.start()];
    const role = (app: (typeof rivals)[number]) =>
      app.screen().includes(READY.replaceAll(" ", ""))
        ? "writer"
        : app.screen().includes(ATTACHED.replaceAll(" ", "")) && "attached";
    await until(
      () => rivals.every(role),
      "both terminals to start",
      () => rivals.map((app) => app.screen()).join("\n---\n"),
    );
    expect(rivals.map(role).sort()).toEqual(["attached", "writer"]);
    const writer = rivals.find((app) => role(app) === "writer");
    const attached = rivals.find((app) => role(app) === "attached");
    await attached?.say("second question");
    await writer?.sees("Reply(second question)");
    expect(questionsOnOneThread(home.entries(home.chats()[0]))).toEqual([
      "first question",
      "second question",
    ]);

    process.kill(writer?.pid() ?? Number.NaN, "SIGTERM");
    await writer?.ended();
    expect(home.locks()).toEqual([]);
  });

  it("says in every new chat that the saved default model is gone", async (context) => {
    const home = await openHome(context, {
      connected: true,
      savedDefault: { provider: "openai", modelId: "o4-mini" },
    });
    const app = home.start();
    const notice =
      "Your default model openai/o4-mini is no longer available. Using openai/gpt-6-luna instead.";
    await app.sees(notice);
    await app.sees("Welcome to OpenCandle. I'm your AI copilot");
    app.mark();
    await app.say("/new");
    await app.sees(notice);
    await app.say("/quit");
    expect(await app.ended()).toBe(0);
  });

  it("shares the browser's chat, printing each message once, and ends when the GUI server dies", async (context) => {
    const home = await openHome(context, { connected: true });
    const gui = await home.startGui();
    const browser = await openBrowserSession(gui.baseUrl);
    await browser.say("first question");

    const terminal = home.start();
    await terminal.sees(ATTACHED);
    await terminal.say("terminal question");
    await terminal.sees("Reply(terminal question)");
    await browser.say("browser question");
    await terminal.sees("Reply(browser question)");
    expect(questionsOnOneThread(home.entries(home.chats()[0]))).toEqual([
      "first question",
      "terminal question",
      "browser question",
    ]);

    gui.child.kill("SIGKILL");
    await terminal.say("lost question");
    await terminal.sees("Lost the connection to the active OpenCandle window");
    expect(await terminal.ended()).toBe(1);
    for (const question of ["terminal", "browser"]) {
      expect(terminal.screen().split(`Reply(${question}question)`)).toHaveLength(2);
    }
  });
});

/** Talks to the GUI server as its page does, on the chat the page opens with. */
async function openBrowserSession(baseUrl: string) {
  const page = await fetch(baseUrl);
  const headers = {
    cookie: page.headers.get("set-cookie")?.split(";")[0] ?? "",
    "content-type": "application/json",
  };
  const bootstrap = await fetch(`${baseUrl}/api/bootstrap`, { headers });
  const { sessionId } = (await bootstrap.json()) as { sessionId: string };
  let sent = 0;
  return {
    async say(prompt: string) {
      const body = JSON.stringify({ sessionId, actionId: `browser-${++sent}`, prompt });
      const url = `${baseUrl}/api/sessions/${sessionId}/runs`;
      let response = await fetch(url, { method: "POST", headers, body });
      // The page also waits for the run before this one to be released.
      for (let tries = 0; response.status === 409 && tries < 50; tries += 1) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        response = await fetch(url, { method: "POST", headers, body });
      }
      expect(await response.text()).toContain("run.completed");
    },
  };
}

async function openHome(
  { onTestFinished }: TestContext,
  options?: Parameters<typeof startTerminalHome>[0],
): Promise<TerminalHome> {
  const home = await startTerminalHome(options);
  onTestFinished(() => home.stop());
  return home;
}

/** The questions a reopened chat shows: those on the branch that ends in the last entry. */
function questionsOnOneThread(entries: SessionEntry[]): string[] {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const questions: string[] = [];
  let entry = entries.at(-1);
  while (entry) {
    if (entry.type === "message" && entry.message?.role === "user") {
      questions.unshift(messageText(entry.message.content));
    }
    entry = entry.parentId ? byId.get(entry.parentId) : undefined;
  }
  return questions;
}
