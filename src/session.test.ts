import { afterEach, describe, expect, test, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import {
  createConversation,
  createMetadata,
  defaultPreferences,
} from "./domain";
import type { Binding } from "./domain";
import {
  failingConsumerForRequest,
  hookConsumerSchema,
  hookConsumers,
} from "./consumers";
import { DocumentSession } from "./session";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

afterEach(() => {
  hookConsumers.set([]);
  vi.useRealTimers();
  vi.resetAllMocks();
});

describe("agent-owned connections", () => {
  test("delivers saved pending asides once and preserves prose permissions", async () => {
    vi.useFakeTimers();
    vi.mocked(invoke).mockResolvedValue(undefined);
    const session = new DocumentSession();
    const text = "The garden study needs more plants.";
    const metadata = createMetadata();
    const conversation = createConversation(
      text,
      metadata,
      { from: 0, to: text.length },
      "What is missing here?",
      "read",
    );
    metadata.threads.push(conversation.thread);
    metadata.requests.push(conversation.request);
    session.update({
      ready: true,
      text,
      metadata,
      preferences: { ...defaultPreferences, autosave: false },
    });
    const binding: Binding = {
      provider: "codex",
      sessionId: crypto.randomUUID(),
      label: "Codex",
      commandPath: "/usr/local/bin/codex",
    };

    await session.bind(binding, metadata.documentId);
    await vi.waitFor(() =>
      expect(session.getSnapshot().metadata.requests[0].state).toBe(
        "delivered",
      ),
    );
    await session.bind({ ...binding }, metadata.documentId);
    await session.deliver(conversation.request.id);

    expect(
      vi
        .mocked(invoke)
        .mock.calls.filter(([method]) => method === "deliver_codex"),
    ).toHaveLength(1);
    expect(session.getSnapshot().text).toBe(text);
    expect(session.getSnapshot().metadata.requests[0]).toMatchObject({
      permission: "read",
      binding,
    });
  });

  test("rejects connection to a different document and leaves failed deliveries for explicit retry", async () => {
    vi.useFakeTimers();
    vi.mocked(invoke).mockResolvedValue(undefined);
    const session = new DocumentSession();
    const metadata = createMetadata();
    const conversation = createConversation(
      "A garden.",
      metadata,
      { from: 0, to: 9 },
      "Check this.",
      "read",
    );
    metadata.threads.push(conversation.thread);
    metadata.requests.push({
      ...conversation.request,
      state: "failed",
      error: "Delivery uncertain",
    });
    session.update({ metadata, text: "A garden." });
    const binding: Binding = {
      provider: "codex",
      sessionId: crypto.randomUUID(),
      label: "Codex",
      commandPath: "/usr/local/bin/codex",
    };

    await expect(session.bind(binding, crypto.randomUUID())).rejects.toThrow(
      "open document changed",
    );
    expect(session.getSnapshot().metadata.defaultAgentId).toBeNull();
    await session.bind(binding, metadata.documentId);
    expect(session.getSnapshot().metadata.requests[0].state).toBe("failed");
    expect(
      vi
        .mocked(invoke)
        .mock.calls.some(([method]) => method === "deliver_codex"),
    ).toBe(false);

    await session.bind(null, metadata.documentId);
    await session.deliver(conversation.request.id);
    expect(session.getSnapshot().metadata.defaultAgentId).toBeNull();
    expect(
      vi
        .mocked(invoke)
        .mock.calls.some(([method]) => method === "deliver_codex"),
    ).toBe(false);
  });

  test("ignores completion from a delivery after the writer changes documents", async () => {
    vi.useFakeTimers();
    let finishDelivery: (() => void) | undefined;
    vi.mocked(invoke).mockImplementation((method) => {
      if (method === "deliver_codex")
        return new Promise((resolve) => {
          finishDelivery = () => resolve(undefined);
        });
      return Promise.resolve(undefined);
    });
    const session = new DocumentSession();
    const metadata = createMetadata();
    const binding: Binding = {
      provider: "codex",
      sessionId: crypto.randomUUID(),
      label: "Codex",
      commandPath: "/usr/local/bin/codex",
    };
    metadata.agents = [{ ...binding, id: `${binding.provider}:${binding.sessionId}` }];
    metadata.defaultAgentId = metadata.agents[0].id;
    const conversation = createConversation(
      "A garden.",
      metadata,
      { from: 0, to: 9 },
      "Check this.",
      "read",
    );
    metadata.threads.push(conversation.thread);
    metadata.requests.push(conversation.request);
    session.update({ metadata });
    const delivery = session.deliver(conversation.request.id);
    await vi.waitFor(() => expect(finishDelivery).toBeDefined());
    const nextMetadata = createMetadata();
    session.update({ epoch: 1, metadata: nextMetadata, dirty: false });
    finishDelivery?.();
    await delivery;
    expect(session.getSnapshot().metadata).toBe(nextMetadata);
    expect(session.getSnapshot().dirty).toBe(false);
  });
});

test("attachment confirmation clears candidates and completes its repair work", async () => {
  vi.useFakeTimers();
  vi.mocked(invoke).mockResolvedValue(undefined);
  const session = new DocumentSession();
  const metadata = createMetadata();
  const conversation = createConversation(
    "A garden.",
    metadata,
    { from: 0, to: 9 },
    "Keep this attached.",
    "read",
  );
  conversation.thread.anchor!.status = "detached";
  conversation.thread.anchorSuggestions.push({
    id: crypto.randomUUID(),
    label: "Garden",
    anchor: {
      from: 0,
      to: 9,
      quote: "A garden.",
      before: "",
      after: "",
      status: "attached",
    },
  });
  metadata.threads.push(conversation.thread);
  metadata.requests.push({
    ...conversation.request,
    messageId: null,
    trigger: { kind: "anchor_detached" },
    state: "delivered",
  });
  session.update({ text: "A garden.", metadata });
  session.reanchor(conversation.thread.id, { from: 0, to: 9 });
  expect(session.getSnapshot().metadata.threads[0].anchor!.status).toBe(
    "attached",
  );
  expect(session.getSnapshot().metadata.threads[0].anchorSuggestions).toEqual(
    [],
  );
  expect(session.getSnapshot().metadata.requests[0].state).toBe("answered");
});

test("waits for recovered delivery reconciliation before enabling the editor", async () => {
  vi.useFakeTimers();
  const metadata = createMetadata();
  const conversation = createConversation(
    "A garden.",
    metadata,
    { from: 0, to: 9 },
    "Check this.",
    "read",
  );
  metadata.threads.push(conversation.thread);
  metadata.requests.push({ ...conversation.request, state: "sending" });
  let finishReceipts: (() => void) | undefined;
  vi.mocked(invoke).mockImplementation((method) => {
    if (method === "bootstrap")
      return Promise.resolve({
        configuration: {
          revision: 1,
          effective: { ...defaultPreferences, autosave: false },
        },
        recovery: {
          path: null,
          text: "A garden.",
          metadata,
          expectedHash: null,
          expectedSidecarHash: null,
          events: [],
          saveEvent: null,
        },
        lastPath: null,
        commandPath: "/local/inknb",
        codexPath: null,
        socketPath: "/local/control.sock",
      });
    if (method === "delivery_receipts")
      return new Promise((resolve) => {
        finishReceipts = () => resolve({ [conversation.request.id]: "queued" });
      });
    return Promise.resolve(undefined);
  });
  const session = new DocumentSession();
  const initializing = session.initialize();
  await vi.waitFor(() => expect(finishReceipts).toBeDefined());
  expect(session.getSnapshot().ready).toBe(false);
  finishReceipts?.();
  await initializing;
  expect(session.getSnapshot().ready).toBe(true);
  expect(session.getSnapshot().metadata.requests[0].state).toBe("delivered");
  expect(session.getSnapshot().text).toBe("A garden.");
});

describe("external providers, hook consumers, and reply ergonomics", () => {
  test("connects custom providers without invoking codex delivery and rejects automation", async () => {
    vi.mocked(invoke).mockResolvedValue(undefined);
    const session = new DocumentSession();
    const text = "A clear sentence.";
    const metadata = createMetadata();
    const conversation = createConversation(
      text,
      metadata,
      { from: 0, to: text.length },
      "Review this.",
      "read",
    );
    metadata.threads.push(conversation.thread);
    metadata.requests.push(conversation.request);
    session.update({
      ready: true,
      text,
      metadata,
      preferences: { ...defaultPreferences, autosave: false },
    });

    const connected = (await session.control("agent_connect", {
      documentId: metadata.documentId,
      provider: "antigravity",
      sessionId: "t3-thread-42",
      label: "Antigravity",
      name: "Reviewer",
      role: "Draft review",
    })) as {
      agent: { id: string; provider: string; label: string; name: string };
    };
    expect(connected.agent).toMatchObject({
      id: "antigravity:t3-thread-42",
      provider: "antigravity",
      label: "Antigravity",
      name: "Reviewer",
    });
    expect(session.getSnapshot().metadata.requests[0].state).toBe("pending");
    expect(
      vi
        .mocked(invoke)
        .mock.calls.some(([method]) => method === "deliver_codex"),
    ).toBe(false);

    await expect(
      session.control("agent_connect", {
        documentId: metadata.documentId,
        provider: "automation",
        sessionId: "reserved",
      }),
    ).rejects.toThrow("reserved");
  });

  test("generates messageId when omitted and keeps aside open across edit_propose then conversation_reply", async () => {
    vi.mocked(invoke).mockResolvedValue(undefined);
    const session = new DocumentSession();
    const text = "A vague sentence.";
    const metadata = createMetadata();
    const conversation = createConversation(
      text,
      metadata,
      { from: 0, to: text.length },
      "Make this concrete.",
      "read",
    );
    metadata.threads.push(conversation.thread);
    metadata.requests.push(conversation.request);
    session.update({
      ready: true,
      text,
      metadata,
      preferences: { ...defaultPreferences, autosave: false },
    });
    session.prepareModel();

    await session.control("agent_connect", {
      documentId: metadata.documentId,
      provider: "antigravity",
      sessionId: "session-1",
    });

    const proposal = (await session.control(
      "edit_propose",
      {
        requestId: conversation.request.id,
        revision: 0,
        from: 2,
        to: 7,
        expectedText: "vague",
        replacement: "direct",
        explanation: "Use a concrete adjective.",
      },
      "antigravity:session-1",
    )) as { proposalId: string; threadId: string; status: string };
    expect(proposal.status).toBe("pending");

    const discussionAfterProposal = session
      .getSnapshot()
      .metadata.threads.find((thread) => thread.id === conversation.thread.id)!;
    expect(discussionAfterProposal.resolved).toBe(false);

    const reply = (await session.control(
      "conversation_reply",
      {
        requestId: conversation.request.id,
        content: "Proposed a concrete replacement.",
        status: "complete",
      },
      "antigravity:session-1",
    )) as { messageId: string; resolved: boolean; pending?: string };
    expect(reply.messageId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
    expect(reply.resolved).toBe(false);
    expect(reply.pending).toContain("suggestions awaiting a human decision");
  });

  test("surfaces failing and active hook consumers in requests_list and agents_read", async () => {
    vi.mocked(invoke).mockResolvedValue(undefined);
    const session = new DocumentSession();
    const text = "A clear sentence.";
    const metadata = createMetadata();
    const conversation = createConversation(
      text,
      metadata,
      { from: 0, to: text.length },
      "Check this.",
      "read",
    );
    metadata.threads.push(conversation.thread);
    metadata.requests.push(conversation.request);
    session.update({
      ready: true,
      text,
      metadata,
      preferences: { ...defaultPreferences, autosave: false },
    });

    const failingConsumer = {
      name: "t3-relay",
      target: "webhook:https://relay.example.test",
      documentId: metadata.documentId,
      kinds: ["request.created"],
      connected: true,
      state: "retrying" as const,
      lastCursor: 1,
      failedCursor: 2,
      failedEventId: crypto.randomUUID(),
      failedEventKind: "request.created",
      failedRequestId: conversation.request.id,
      attempts: 3,
      error: "Webhook returned HTTP 403: Forbidden",
      deadLetters: 0,
      deadLetterRequests: [],
      updatedAt: "2026-12-03T00:00:00Z",
      lastSeenAt: "2026-12-03T00:00:00Z",
    };
    hookConsumers.set([failingConsumer]);

    const requests = (await session.control("requests_list", {})) as Array<{
      id: string;
      hookConsumers: Array<{ name: string; error: string | null }>;
    }>;
    expect(requests).toHaveLength(1);
    expect(requests[0].hookConsumers).toHaveLength(1);
    expect(requests[0].hookConsumers[0].name).toBe("t3-relay");
    expect(requests[0].hookConsumers[0].error).toContain("HTTP 403");

    const agents = (await session.control("agents_read", {
      documentId: metadata.documentId,
    })) as { hookConsumers: Array<{ name: string }> };
    expect(agents.hookConsumers.map((consumer) => consumer.name)).toEqual([
      "t3-relay",
    ]);

    expect(
      failingConsumerForRequest(
        hookConsumers.getSnapshot(),
        metadata.documentId,
        conversation.request.id,
      )?.name,
    ).toBe("t3-relay");
  });

  test("rolls back synchronous decision_create when recovery fails", async () => {
    const session = new DocumentSession();
    const text = "Original prose.";
    const metadata = createMetadata();
    metadata.agents.push({
      id: "codex:session-rollback",
      provider: "codex",
      sessionId: "session-rollback",
      label: "Codex",
      commandPath: "",
    });
    metadata.defaultAgentId = "codex:session-rollback";
    session.update({
      ready: true,
      text,
      metadata,
      preferences: { ...defaultPreferences, autosave: false },
    });

    const attemptedDecisions: number[] = [];
    vi.mocked(invoke).mockImplementation(async (command, payload) => {
      if (command === "write_recovery") {
        const snapshot = (payload as { snapshot: { metadata: { decisions: unknown[] } } }).snapshot;
        attemptedDecisions.push(snapshot.metadata.decisions.length);
        throw new Error("Disk full.");
      }
      return undefined;
    });

    await expect(
      session.control("decision_create", {
        documentId: metadata.documentId,
        decisionId: crypto.randomUUID(),
        question: "Keep this framing?",
        options: [{ label: "Yes", detail: "Keep it." }],
        recommended: 0,
      }),
    ).rejects.toThrow("Disk full.");
    expect(attemptedDecisions).toContain(1);
    expect(session.getWorkingSnapshot().metadata.decisions).toHaveLength(0);
  });

  test("rolls back post-await component_mount without reinstating revoked edit permission", async () => {
    const session = new DocumentSession();
    const text = "Original prose.";
    const metadata = createMetadata();
    const conversation = createConversation(
      text,
      metadata,
      { from: 0, to: text.length },
      "Discuss this.",
      "read",
    );
    metadata.threads.push(conversation.thread);
    session.update({
      ready: true,
      text,
      metadata,
      preferences: { ...defaultPreferences, autosave: false, agent_edits: true },
    });

    let releaseInfo!: () => void;
    const infoGate = new Promise<void>((resolve) => {
      releaseInfo = resolve;
    });
    const attemptedComponents: number[] = [];
    vi.mocked(invoke).mockImplementation(async (command, payload) => {
      if (command === "component_info") {
        await infoGate;
        return { manifest: { title: "Evidence" } };
      }
      if (command === "write_recovery") {
        const snapshot = (
          payload as { snapshot: { metadata: { threads: Array<{ components: unknown[] }> } } }
        ).snapshot;
        attemptedComponents.push(snapshot.metadata.threads[0].components.length);
        throw new Error("Disk full.");
      }
      return undefined;
    });

    const mounting = session.control("component_mount", {
      documentId: metadata.documentId,
      revision: metadata.revision,
      threadId: conversation.thread.id,
      componentId: crypto.randomUUID(),
      bundleId: "a".repeat(64),
      data: { count: 1 },
      state: { open: true },
    });

    await vi.waitFor(() => {
      expect(vi.mocked(invoke)).toHaveBeenCalledWith("component_info", {
        bundleId: "a".repeat(64),
      });
    });

    session.configure({
      ...defaultPreferences,
      autosave: false,
      agent_edits: false,
    });
    expect(session.agentAccess).toBe("read");
    releaseInfo();

    await expect(mounting).rejects.toThrow("Disk full.");
    expect(attemptedComponents).toContain(1);
    expect(
      session.getWorkingSnapshot().metadata.threads[0].components,
    ).toHaveLength(0);
    expect(session.agentAccess).toBe("read");
  });

  test("keeps provisional transaction edits out of recovery so subsequent human edits keep a consistent history head", async () => {
    const session = new DocumentSession();
    const metadata = createMetadata();
    session.update({
      ready: true,
      text: "Seed.",
      metadata,
      preferences: { ...defaultPreferences, autosave: false },
    });

    let storedHead: string | null = null;
    let writes = 0;

    vi.mocked(invoke).mockImplementation(async (command, payload) => {
      if (command !== "write_recovery") return undefined;
      writes += 1;
      const snapshot = (
        payload as {
          snapshot: {
            text: string;
            history?: Array<{
              from: number;
              removed: string;
              inserted: string;
              beforeLength: number;
              baseline?: string;
            }>;
          };
        }
      ).snapshot;
      for (const change of snapshot.history ?? []) {
        if (storedHead === null && change.baseline !== undefined)
          storedHead = change.baseline;
        if (storedHead === null) throw new Error("Missing history baseline.");
        if (
          storedHead.length !== change.beforeLength ||
          storedHead.slice(change.from, change.from + change.removed.length) !==
            change.removed
        )
          throw new Error("History head mismatch.");
        storedHead =
          storedHead.slice(0, change.from) +
          change.inserted +
          storedHead.slice(change.from + change.removed.length);
      }
      expect(storedHead).toBe(snapshot.text);
      return undefined;
    });

    session.prepareModel();
    session.model!.applySource([
      { from: 0, to: "Seed.".length, insert: "Garden." },
    ]);
    await session.recover();
    expect(storedHead).toBe("Garden.");
    expect(writes).toBe(1);

    const failing = session.transact(async () => {
      session.model!.applySource([
        { from: 0, to: "Garden.".length, insert: "Yard." },
      ]);
      await new Promise((resolve) => setTimeout(resolve, 15));
      throw new Error("Control aborted.");
    });

    await expect(failing).rejects.toThrow("Control aborted.");
    expect(writes).toBe(1);
    expect(storedHead).toBe("Garden.");
    expect(session.getWorkingSnapshot().text).toBe("Garden.");

    session.prepareModel();
    session.model!.applySource([
      { from: 0, to: "Garden.".length, insert: "Field." },
    ]);
    await session.recover();
    expect(writes).toBe(2);
    expect(storedHead).toBe("Field.");
  });

  test("preserves completed save state when document_move fails and keeps concurrent edits dirty when saveTo fails", async () => {
    const session = new DocumentSession();
    const metadata = createMetadata();
    session.update({
      ready: true,
      path: "/tmp/original.md",
      text: "Dirty draft.",
      metadata,
      dirty: true,
      preferences: { ...defaultPreferences, autosave: false },
    });

    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "inspect_files")
        return { document: { hash: null, sidecarHash: null }, sources: {} };
      if (command === "persist_document")
        return { hash: "1".repeat(64), sidecarHash: "2".repeat(64) };
      if (command === "move_document")
        throw new Error("Destination already exists.");
      return undefined;
    });

    await expect(
      session.control("document_move", {
        documentId: metadata.documentId,
        revision: metadata.revision,
        path: "/tmp/moved.md",
      }),
    ).rejects.toThrow("Destination already exists.");

    expect(session.getWorkingSnapshot().dirty).toBe(false);
    expect(session.getWorkingSnapshot().metadata.documentHash).toBe(
      "1".repeat(64),
    );

    let releasePersist!: () => void;
    const persistGate = new Promise<void>((resolve) => {
      releasePersist = resolve;
    });
    const recoveredSnapshots: Array<{ path: string | null; text: string }> = [];
    vi.mocked(invoke).mockImplementation(async (command, payload) => {
      if (command === "inspect_files")
        return { document: { hash: null, sidecarHash: null }, sources: {} };
      if (command === "persist_document") {
        await persistGate;
        throw new Error("Read-only volume.");
      }
      if (command === "write_recovery") {
        const snapshot = (
          payload as { snapshot: { path: string | null; text: string } }
        ).snapshot;
        recoveredSnapshots.push({ path: snapshot.path, text: snapshot.text });
        return undefined;
      }
      return undefined;
    });

    const savingAs = session.saveTo("/tmp/failed-copy.md", false);
    await vi.waitFor(() => {
      expect(vi.mocked(invoke)).toHaveBeenCalledWith(
        "persist_document",
        expect.anything(),
      );
    });
    session.prepareModel();
    session.model!.applySource([
      {
        from: "Dirty draft.".length,
        to: "Dirty draft.".length,
        insert: " Added while saving.",
      },
    ]);
    releasePersist();

    await expect(savingAs).rejects.toThrow("Read-only volume.");
    expect(session.getWorkingSnapshot().path).toBe("/tmp/original.md");
    expect(session.getWorkingSnapshot().dirty).toBe(true);
    expect(recoveredSnapshots.at(-1)).toEqual({
      path: "/tmp/original.md",
      text: "Dirty draft. Added while saving.",
    });
  });

  test("delivers concurrent review requests created while a later-failing transaction was suspended", async () => {
    const session = new DocumentSession();
    const text = "Original sentence.";
    const metadata = createMetadata();
    const agent = {
      id: "codex:22222222-2222-4222-8222-222222222222",
      provider: "codex" as const,
      sessionId: "22222222-2222-4222-8222-222222222222",
      label: "Codex",
      commandPath: "/usr/local/bin/codex",
    };
    metadata.agents.push(agent);
    metadata.defaultAgentId = agent.id;
    const conversation = createConversation(
      text,
      metadata,
      { from: 0, to: text.length },
      "Discuss.",
      "read",
    );
    metadata.threads.push(conversation.thread);
    metadata.proposals.push({
      id: crypto.randomUUID(),
      threadId: conversation.thread.id,
      requestId: null,
      revision: metadata.revision,
      from: 0,
      to: text.length,
      expectedText: text,
      replacement: "Revised sentence.",
      explanation: "Tighten.",
      status: "pending",
      createdAt: "2026-12-03T00:00:00Z",
      replaces: null,
    });
    session.update({
      ready: true,
      text,
      metadata,
      preferences: { ...defaultPreferences, autosave: false },
    });

    let releaseInfo!: () => void;
    const infoGate = new Promise<void>((resolve) => {
      releaseInfo = resolve;
    });
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "component_info") {
        await infoGate;
        throw new Error("Bundle missing.");
      }
      return undefined;
    });

    const mounting = session.control("component_mount", {
      documentId: metadata.documentId,
      revision: metadata.revision,
      threadId: conversation.thread.id,
      componentId: crypto.randomUUID(),
      bundleId: "c".repeat(64),
      data: {},
      state: {},
    });

    await vi.waitFor(() => {
      expect(vi.mocked(invoke)).toHaveBeenCalledWith("component_info", {
        bundleId: "c".repeat(64),
      });
    });

    session.model!.applySource([
      { from: 0, to: text.length, insert: "User rewrote it." },
    ]);
    releaseInfo();

    await expect(mounting).rejects.toThrow("Bundle missing.");
    await vi.waitFor(() => {
      expect(vi.mocked(invoke)).toHaveBeenCalledWith(
        "deliver_codex",
        expect.anything(),
      );
    });
  });

  test("preserves existing read snapshots when an unrelated validation fails", async () => {
    vi.mocked(invoke).mockResolvedValue(undefined);
    const session = new DocumentSession();
    const text = "Anchor target sentence.";
    const metadata = createMetadata();
    metadata.agents.push({
      id: "codex:session-snap",
      provider: "codex",
      sessionId: "session-snap",
      label: "Codex",
      commandPath: "",
    });
    metadata.defaultAgentId = "codex:session-snap";
    session.update({
      ready: true,
      text,
      metadata,
      preferences: { ...defaultPreferences, autosave: false },
    });

    const read = (await session.control("document_read", {})) as {
      revision: number;
    };

    await expect(
      session.control("document_format", {
        documentId: metadata.documentId,
        revision: read.revision + 99,
        format: "latex",
      }),
    ).rejects.toThrow("The document changed. Read document_read again.");

    const decision = (await session.control("decision_create", {
      documentId: metadata.documentId,
      decisionId: crypto.randomUUID(),
      question: "Keep this sentence?",
      options: [{ label: "Yes", detail: "Keep it." }],
      recommended: 0,
      revision: read.revision,
      from: 0,
      to: text.length,
      expectedText: text,
    })) as { decision: { anchor: { quote: string } | null } };
    expect(decision.decision.anchor?.quote).toBe(text);
  });

  test("rolls back request_retry from sending to failed when recovery fails", async () => {
    const session = new DocumentSession();
    const text = "Original prose.";
    const metadata = createMetadata();
    const agent = {
      id: "codex:11111111-1111-4111-8111-111111111111",
      provider: "codex" as const,
      sessionId: "11111111-1111-4111-8111-111111111111",
      label: "Codex",
      commandPath: "/usr/local/bin/codex",
    };
    metadata.agents.push(agent);
    metadata.defaultAgentId = agent.id;
    const conversation = createConversation(
      text,
      metadata,
      { from: 0, to: text.length },
      "Check this.",
      "read",
    );
    conversation.request.state = "failed";
    conversation.request.error = "Previous failure.";
    conversation.request.binding = agent;
    metadata.threads.push(conversation.thread);
    metadata.requests.push(conversation.request);
    session.update({
      ready: true,
      text,
      metadata,
      preferences: { ...defaultPreferences, autosave: false },
    });

    const attemptedStates: string[] = [];
    vi.mocked(invoke).mockImplementation(async (command, payload) => {
      if (command === "reset_delivery") return undefined;
      if (command === "write_recovery") {
        const snapshot = (
          payload as { snapshot: { metadata: { requests: Array<{ state: string }> } } }
        ).snapshot;
        attemptedStates.push(snapshot.metadata.requests[0].state);
        throw new Error("Disk full.");
      }
      return undefined;
    });

    await expect(
      session.control("request_retry", {
        requestId: conversation.request.id,
        confirmedNotQueued: true,
      }),
    ).rejects.toThrow("Disk full.");

    expect(attemptedStates).toContain("sending");
    expect(vi.mocked(invoke)).not.toHaveBeenCalledWith(
      "deliver_codex",
      expect.anything(),
    );
    const restored = session
      .getWorkingSnapshot()
      .metadata.requests.find((item) => item.id === conversation.request.id);
    expect(restored?.state).toBe("failed");
    expect(restored?.error).toBe("Previous failure.");
    expect(restored?.binding?.sessionId).toBe(agent.sessionId);
  });

  test("preserves concurrent external edits and avoids duplicate sources on source_attach retry", async () => {
    const session = new DocumentSession();
    const text = "Original prose.";
    const metadata = createMetadata();
    const conversation = createConversation(
      text,
      metadata,
      { from: 0, to: text.length },
      "Discuss this.",
      "read",
    );
    const agentMessageId = crypto.randomUUID();
    conversation.thread.messages.push({
      id: agentMessageId,
      author: "agent",
      content: "Checked.",
      createdAt: "2026-12-03T00:00:00Z",
      sources: [],
      images: [],
    });
    metadata.threads.push(conversation.thread);
    session.update({
      ready: true,
      text,
      metadata,
      preferences: { ...defaultPreferences, autosave: false },
    });

    let releaseFingerprint!: () => void;
    const fingerprintGate = new Promise<void>((resolve) => {
      releaseFingerprint = resolve;
    });
    let failRecovery = true;
    const attachedEvents: string[] = [];

    vi.mocked(invoke).mockImplementation(async (command, payload) => {
      if (command === "source_fingerprint") {
        if (failRecovery) await fingerprintGate;
        return "a".repeat(64);
      }
      if (command === "write_recovery") {
        if (failRecovery) throw new Error("Disk full.");
        const snapshot = (
          payload as {
            snapshot: { events: Array<{ kind: string; payload: { sourceId?: string } }> };
          }
        ).snapshot;
        for (const event of snapshot.events)
          if (event.kind === "source.attached" && event.payload.sourceId)
            attachedEvents.push(event.payload.sourceId);
      }
      return undefined;
    });

    const attaching = session.control("source_attach", {
      messageId: agentMessageId,
      path: "/tmp/reference.md",
      label: "Reference",
    });

    await vi.waitFor(() => {
      expect(vi.mocked(invoke)).toHaveBeenCalledWith("source_fingerprint", {
        path: "/tmp/reference.md",
      });
    });

    session.model!.applySource([
      { from: text.length, to: text.length, insert: " User addition." },
    ]);
    releaseFingerprint();

    await expect(attaching).rejects.toThrow("Disk full.");
    expect(session.getWorkingSnapshot().text).toBe(
      "Original prose. User addition.",
    );
    const afterFailure = session
      .getWorkingSnapshot()
      .metadata.threads[0].messages.find((m) => m.id === agentMessageId)!;
    expect(afterFailure.sources).toHaveLength(0);

    failRecovery = false;
    await session.control("source_attach", {
      messageId: agentMessageId,
      path: "/tmp/reference.md",
      label: "Reference",
    });
    const afterRetry = session
      .getWorkingSnapshot()
      .metadata.threads[0].messages.find((m) => m.id === agentMessageId)!;
    expect(afterRetry.sources).toHaveLength(1);
    expect(attachedEvents).toEqual([afterRetry.sources[0].id]);
    expect(session.getWorkingSnapshot().text).toBe(
      "Original prose. User addition.",
    );
  });

  test("defers permission change events during a transaction so rollback still succeeds at the surviving revision", async () => {
    const session = new DocumentSession();
    const metadata = createMetadata();
    session.update({
      ready: true,
      text: "Garden.",
      metadata,
      preferences: { ...defaultPreferences, autosave: false, agent_edits: true },
    });

    const publishedEvents: Array<{ kind: string; revision: number }> = [];
    let recoveryWrites = 0;
    vi.mocked(invoke).mockImplementation(async (command, payload) => {
      if (command === "write_recovery") {
        recoveryWrites += 1;
        return undefined;
      }
      if (command === "publish_events") {
        const events = (
          payload as { events: Array<{ kind: string; revision: number }> }
        ).events;
        publishedEvents.push(...events);
        return undefined;
      }
      return undefined;
    });

    let releaseAbort!: () => void;
    const abortGate = new Promise<void>((resolve) => {
      releaseAbort = resolve;
    });

    const failing = session.transact(async () => {
      session.model!.applySource([
        { from: 0, to: "Garden.".length, insert: "Yard." },
      ]);
      await abortGate;
      throw new Error("Aborted.");
    });

    await vi.waitFor(() => {
      expect(session.getWorkingSnapshot().text).toBe("Yard.");
    });
    session.configure({
      ...defaultPreferences,
      autosave: false,
      agent_edits: false,
    });
    expect(recoveryWrites).toBe(0);
    releaseAbort();

    await expect(failing).rejects.toThrow("Aborted.");
    expect(session.getWorkingSnapshot().text).toBe("Garden.");
    expect(session.agentAccess).toBe("read");
    expect(publishedEvents).toEqual([
      expect.objectContaining({
        kind: "document.access_changed",
        revision: metadata.revision,
      }),
    ]);
  });

  test("does not postpone autosave indefinitely during read-only polling and rolls back custom-provider delivery binding on failure", async () => {
    vi.useFakeTimers();
    try {
      const session = new DocumentSession();
      const metadata = createMetadata();
      const customAgent = {
        id: "antigravity:session-custom",
        provider: "antigravity",
        sessionId: "session-custom",
        label: "Antigravity",
        commandPath: "",
      };
      metadata.agents.push(customAgent);
      metadata.defaultAgentId = customAgent.id;
      const conversation = createConversation(
        "Draft.",
        metadata,
        { from: 0, to: 6 },
        "Check.",
        "read",
      );
      conversation.request.binding = null;
      metadata.threads.push(conversation.thread);
      metadata.requests.push(conversation.request);
      session.update({
        ready: true,
        path: "/tmp/autosave-poll.md",
        text: "Draft.",
        metadata,
        preferences: { ...defaultPreferences, autosave: true },
      });

      let persisted = 0;
      vi.mocked(invoke).mockImplementation(async (command) => {
        if (command === "inspect_files")
          return { document: { hash: null, sidecarHash: null }, sources: {} };
        if (command === "persist_document") {
          persisted += 1;
          return { hash: "3".repeat(64), sidecarHash: "4".repeat(64) };
        }
        return undefined;
      });

      session.prepareModel();
      session.model!.applySource([{ from: 6, to: 6, insert: " More." }]);
      for (let step = 0; step < 4; step += 1) {
        await vi.advanceTimersByTimeAsync(300);
        await session.control("requests_list", {});
      }
      expect(persisted).toBeGreaterThanOrEqual(1);

      vi.mocked(invoke).mockImplementation(async (command) => {
        if (command === "write_recovery") throw new Error("Disk full.");
        return undefined;
      });
      await expect(session.deliver(conversation.request.id)).rejects.toThrow(
        "Disk full.",
      );
      const afterFailedDeliver = session
        .getWorkingSnapshot()
        .metadata.requests.find((item) => item.id === conversation.request.id);
      expect(afterFailedDeliver?.binding).toBeNull();
      expect(afterFailedDeliver?.state).toBe("pending");
    } finally {
      vi.useRealTimers();
    }
  });

  test("compensates failed source_attach when tainted by a same-revision receipt", async () => {
    const session = new DocumentSession();
    const metadata = createMetadata();
    const conversation = createConversation(
      "Original prose.",
      metadata,
      { from: 0, to: "Original prose.".length },
      "Review this.",
      "edit",
    );
    const agentMessageId = crypto.randomUUID();
    conversation.thread.messages.push({
      id: agentMessageId,
      author: "agent",
      content: "Checking.",
      createdAt: new Date().toISOString(),
      sources: [],
      images: [],
      references: [],
      annotations: [],
    });
    metadata.threads.push(conversation.thread);
    metadata.requests.push(conversation.request);
    session.update({
      ready: true,
      path: "/tmp/source-receipt-taint.md",
      text: "Original prose.",
      metadata,
      preferences: { ...defaultPreferences, autosave: false },
    });

    let releaseFingerprint!: () => void;
    const fingerprintGate = new Promise<void>((resolve) => {
      releaseFingerprint = resolve;
    });
    const attachedEvents: string[] = [];
    let failRecovery = true;
    vi.mocked(invoke).mockImplementation(async (command, payload) => {
      if (command === "source_fingerprint") {
        await fingerprintGate;
        return "b".repeat(64);
      }
      if (command === "write_recovery") {
        if (failRecovery) throw new Error("Recovery write failed.");
        const snapshot = (
          payload as {
            snapshot: { events: Array<{ kind: string; payload: { sourceId?: string } }> };
          }
        ).snapshot;
        for (const event of snapshot.events) {
          if (event.kind === "source.attached" && event.payload.sourceId)
            attachedEvents.push(event.payload.sourceId);
        }
        return undefined;
      }
      return undefined;
    });

    const attaching = session.control("source_attach", {
      messageId: agentMessageId,
      path: "/tmp/notes.md",
      label: "Notes",
    });

    await vi.waitFor(() => {
      expect(vi.mocked(invoke)).toHaveBeenCalledWith("source_fingerprint", {
        path: "/tmp/notes.md",
      });
    });

    session.changed({
      ...session.getWorkingSnapshot().metadata,
      requests: session.getWorkingSnapshot().metadata.requests.map((request) =>
        request.id === conversation.request.id
          ? {
              ...request,
              state: "delivered" as const,
              deliveredAt: new Date().toISOString(),
            }
          : request,
      ),
    });
    releaseFingerprint();

    await expect(attaching).rejects.toThrow("Recovery write failed.");
    const messageAfterFailure = session
      .getWorkingSnapshot()
      .metadata.threads[0].messages.find((m) => m.id === agentMessageId)!;
    expect(messageAfterFailure.sources).toHaveLength(0);

    failRecovery = false;
    await session.recover();
    expect(attachedEvents).toHaveLength(0);
  });

  test("does not strand document.access_changed when configure runs during an in-flight recovery", async () => {
    const session = new DocumentSession();
    const metadata = createMetadata();
    session.update({
      ready: true,
      text: "Garden.",
      metadata,
      preferences: { ...defaultPreferences, autosave: false, agent_edits: true },
    });

    let releaseFirstWrite!: () => void;
    const firstWriteGate = new Promise<void>((resolve) => {
      releaseFirstWrite = resolve;
    });
    const recoveredEventKinds: string[] = [];
    let writeCount = 0;
    vi.mocked(invoke).mockImplementation(async (command, payload) => {
      if (command === "write_recovery") {
        writeCount += 1;
        const snapshot = (
          payload as { snapshot: { events: Array<{ kind: string }> } }
        ).snapshot;
        if (writeCount === 1) await firstWriteGate;
        recoveredEventKinds.push(...snapshot.events.map((event) => event.kind));
        return undefined;
      }
      return undefined;
    });

    session.prepareModel();
    session.model!.applySource([{ from: 7, to: 7, insert: " Path." }]);
    const firstRecovery = session.recover();
    await vi.waitFor(() => {
      expect(writeCount).toBe(1);
    });

    session.configure({
      ...defaultPreferences,
      autosave: false,
      agent_edits: false,
    });
    releaseFirstWrite();

    await firstRecovery;
    await vi.waitFor(() => {
      expect(recoveredEventKinds).toContain("document.access_changed");
    });
    expect(writeCount).toBe(2);
  });

  test("emits document.access_changed when a rolled-back provisional override masked a default preference change", async () => {
    const session = new DocumentSession();
    const metadata = createMetadata();
    session.update({
      ready: true,
      text: "Garden.",
      metadata,
      preferences: { ...defaultPreferences, autosave: false, agent_edits: true },
    });

    let releaseRecovery!: () => void;
    const recoveryGate = new Promise<void>((resolve) => {
      releaseRecovery = resolve;
    });
    const publishedEvents: Array<{
      kind: string;
      payload: Record<string, unknown>;
    }> = [];
    vi.mocked(invoke).mockImplementation(async (command, payload) => {
      if (command === "write_recovery") {
        await recoveryGate;
        throw new Error("Recovery failed.");
      }
      if (command === "publish_events") {
        publishedEvents.push(
          ...(
            payload as {
              events: Array<{ kind: string; payload: Record<string, unknown> }>;
            }
          ).events,
        );
        return undefined;
      }
      return undefined;
    });

    const failing = session.transact(async () => {
      session.changed({
        ...session.getWorkingSnapshot().metadata,
        agentAccess: "read",
      });
      await session.recover();
    });

    await vi.waitFor(() => {
      expect(session.getWorkingSnapshot().metadata.agentAccess).toBe("read");
    });

    session.configure({
      ...defaultPreferences,
      autosave: false,
      agent_edits: false,
    });
    releaseRecovery();

    await expect(failing).rejects.toThrow("Recovery failed.");
    expect(session.getWorkingSnapshot().metadata.agentAccess).toBeNull();
    expect(session.agentAccess).toBe("read");
    expect(publishedEvents).toEqual([
      expect.objectContaining({
        kind: "document.access_changed",
        payload: { agentAccess: "read", agentAccessOverride: null },
      }),
    ]);
  });

  test("flushes overdue autosave at transaction boundaries during queued read-only controls", async () => {
    vi.useFakeTimers();
    try {
      const session = new DocumentSession();
      const metadata = createMetadata();
      session.update({
        ready: true,
        path: "/tmp/queued-reads-autosave.md",
        text: "Draft.",
        metadata,
        preferences: { ...defaultPreferences, autosave: true },
      });

      let persisted = 0;
      vi.mocked(invoke).mockImplementation(async (command) => {
        if (command === "inspect_files")
          return { document: { hash: null, sidecarHash: null }, sources: {} };
        if (command === "persist_document") {
          persisted += 1;
          return { hash: "5".repeat(64), sidecarHash: "6".repeat(64) };
        }
        if (command === "history_read") {
          await new Promise((resolve) => setTimeout(resolve, 250));
          return { entries: [], hasMore: false };
        }
        return undefined;
      });

      session.prepareModel();
      session.model!.applySource([{ from: 6, to: 6, insert: " Edit." }]);
      const queued = Array.from({ length: 12 }, () =>
        session.control("history_read", {}),
      );

      await vi.advanceTimersByTimeAsync(1500);
      expect(persisted).toBeGreaterThanOrEqual(1);

      await vi.advanceTimersByTimeAsync(3000);
      await Promise.all(queued);
    } finally {
      vi.useRealTimers();
    }
  });

  test("removes uncommitted component.event entries on failure with or without concurrent edits", async () => {
    for (const concurrentEdit of [false, true]) {
      const session = new DocumentSession();
      const metadata = createMetadata();
      const conversation = createConversation(
        "Draft.",
        metadata,
        { from: 0, to: 6 },
        "Check.",
        "read",
      );
      const componentId = crypto.randomUUID();
      conversation.thread.components.push({
        id: componentId,
        bundleId: "a".repeat(64),
        title: "Counter",
        revision: 0,
        data: {},
        state: {},
        hidden: false,
      });
      metadata.threads.push(conversation.thread);
      session.update({
        ready: true,
        text: "Draft.",
        metadata,
        preferences: { ...defaultPreferences, autosave: false },
      });

      let fail = true;
      const emitted: string[] = [];
      vi.mocked(invoke).mockImplementation(async (command, payload) => {
        if (command === "write_recovery") {
          if (fail) {
            if (concurrentEdit) {
              session.model!.applySource([
                { from: 6, to: 6, insert: " More." },
              ]);
            }
            throw new Error("Disk full.");
          }
          const snapshot = (
            payload as {
              snapshot: { events: Array<{ id: string; kind: string }> };
            }
          ).snapshot;
          emitted.push(
            ...snapshot.events
              .filter((event) => event.kind === "component.event")
              .map((event) => event.id),
          );
        }
        return undefined;
      });

      const action = {
        kind: "component-message" as const,
        componentId,
        message: { type: "event" as const, name: "increment", payload: 1 },
      };
      await expect(session.asideAction(action)).rejects.toThrow("Disk full.");
      fail = false;
      await session.asideAction(action);
      expect(emitted).toHaveLength(1);
      expect(session.getWorkingSnapshot().text).toBe(
        concurrentEdit ? "Draft. More." : "Draft.",
      );
    }
  });

  test("resolves component-message when its own recovery write succeeds even if a concurrent edit recovery write fails", async () => {
    const session = new DocumentSession();
    const metadata = createMetadata();
    const conversation = createConversation(
      "Draft.",
      metadata,
      { from: 0, to: 6 },
      "Check.",
      "read",
    );
    const componentId = crypto.randomUUID();
    conversation.thread.components.push({
      id: componentId,
      bundleId: "a".repeat(64),
      title: "Counter",
      revision: 0,
      data: {},
      state: {},
      hidden: false,
    });
    metadata.threads.push(conversation.thread);
    session.update({
      ready: true,
      text: "Draft.",
      metadata,
      preferences: { ...defaultPreferences, autosave: false },
    });

    let writes = 0;
    const emitted: string[] = [];
    vi.mocked(invoke).mockImplementation(async (command, payload) => {
      if (command === "write_recovery") {
        writes += 1;
        if (writes === 1) {
          session.model!.applySource([{ from: 6, to: 6, insert: " More." }]);
          const snapshot = (
            payload as {
              snapshot: { events: Array<{ id: string; kind: string }> };
            }
          ).snapshot;
          emitted.push(
            ...snapshot.events
              .filter((event) => event.kind === "component.event")
              .map((event) => event.id),
          );
          return undefined;
        }
        throw new Error("Disk full.");
      }
      return undefined;
    });

    const action = {
      kind: "component-message" as const,
      componentId,
      message: { type: "event" as const, name: "increment", payload: 1 },
    };
    await expect(session.asideAction(action)).resolves.toEqual({
      componentId,
      revision: 0,
    });
    expect(emitted).toHaveLength(1);
    expect(session.getWorkingSnapshot().text).toBe("Draft. More.");
    await vi.waitFor(() => {
      expect(writes).toBe(2);
      expect(session.getWorkingSnapshot().error).toBe("Disk full.");
    });
  });

  test("catches up default recover() when an edit arrives mid-write so published text matches the live model", async () => {
    const { captureDocument } = await import("./native-document");
    const session = new DocumentSession();
    session.update({
      ready: true,
      text: "Draft.",
      metadata: createMetadata(),
      preferences: { ...defaultPreferences, autosave: false },
    });
    const release = session.retainModel();
    try {
      session.model!.applySource([{ from: 6, to: 6, insert: " A." }]);
      let writes = 0;
      vi.mocked(invoke).mockImplementation(async (command) => {
        if (command === "write_recovery") {
          writes += 1;
          if (writes === 1) {
            session.model!.applySource([{ from: 9, to: 9, insert: " B." }]);
          }
        }
        return undefined;
      });
      await session.recover();
      expect(writes).toBe(2);
      expect(session.getSnapshot().text).toBe("Draft. A. B.");
      expect(session.getWorkingSnapshot().text).toBe("Draft. A. B.");
      expect(() =>
        captureDocument(session.model!.state.doc, session.getSnapshot().text),
      ).not.toThrow();
    } finally {
      release();
    }
  });

  test("does not resolve comment asideAction until final delivered request state is durable", async () => {
    const session = new DocumentSession();
    const metadata = createMetadata();
    const codexAgent = {
      id: "codex:session-comment-durable",
      provider: "codex",
      sessionId: "session-comment-durable",
      label: "Codex",
      commandPath: "/usr/local/bin/codex",
    };
    metadata.agents.push(codexAgent);
    metadata.defaultAgentId = codexAgent.id;
    const existing = createConversation(
      "Draft.",
      metadata,
      { from: 0, to: 6 },
      "First note.",
      "read",
    );
    metadata.threads.push(existing.thread);
    session.update({
      ready: true,
      path: "/tmp/comment-delivery-durable.md",
      text: "Draft.",
      metadata,
      preferences: { ...defaultPreferences, autosave: false },
    });

    const recordedStates: string[] = [];
    vi.mocked(invoke).mockImplementation(async (command, payload) => {
      if (command === "write_recovery") {
        const snapshot = (
          payload as {
            snapshot: { metadata: { requests: Array<{ state: string }> } };
          }
        ).snapshot;
        const latestState = snapshot.metadata.requests.at(-1)?.state ?? "none";
        recordedStates.push(latestState);
        if (latestState === "delivered") {
          throw new Error("Final recovery write failed.");
        }
      }
      if (command === "deliver_codex") {
        return undefined;
      }
      return undefined;
    });

    await expect(
      session.asideAction(
        {
          kind: "comment",
          threadId: existing.thread.id,
          content: "Please check.",
        },
        {
          revision: metadata.revision,
          selection: { from: 0, to: 6 },
          composerAnchor: null,
          composerPreviewAnchor: null,
          drafts: {},
        },
      ),
    ).rejects.toThrow("Final recovery write failed.");
    expect(recordedStates).toEqual(["pending", "sending", "delivered"]);
  });

  test("continues to delivery when comment or selection-comment commits before a concurrent edit and restores pending on staging failure", async () => {
    for (const kind of ["comment", "selection-comment"] as const) {
      const session = new DocumentSession();
      const metadata = createMetadata();
      const codexAgent = {
        id: "codex:session-comment-concurrent",
        provider: "codex",
        sessionId: "session-comment-concurrent",
        label: "Codex",
        commandPath: "/usr/local/bin/codex",
      };
      metadata.agents.push(codexAgent);
      metadata.defaultAgentId = codexAgent.id;
      const existing = createConversation(
        "Draft prose.",
        metadata,
        { from: 0, to: 5 },
        "First note.",
        "read",
      );
      metadata.threads.push(existing.thread);
      session.update({
        ready: true,
        path: "/tmp/comment-concurrent-edit.md",
        text: "Draft prose.",
        metadata,
        preferences: { ...defaultPreferences, autosave: false },
      });

      let writes = 0;
      let dispatched = 0;
      const recordedStates: string[] = [];
      vi.mocked(invoke).mockImplementation(async (command, payload) => {
        if (command === "write_recovery") {
          writes += 1;
          const snapshot = (
            payload as {
              snapshot: { metadata: { requests: Array<{ state: string }> } };
            }
          ).snapshot;
          const latestState = snapshot.metadata.requests.at(-1)?.state ?? "none";
          recordedStates.push(latestState);
          if (writes === 1) {
            const end = session.getWorkingSnapshot().text.length;
            session.model!.applySource([{ from: end, to: end, insert: " More." }]);
            return undefined;
          }
          if (latestState === "sending") {
            throw new Error("Staging failed.");
          }
        }
        if (command === "deliver_codex") {
          dispatched += 1;
        }
        return undefined;
      });

      const action =
        kind === "comment"
          ? {
              kind,
              threadId: existing.thread.id,
              content: "Please check.",
            }
          : {
              kind,
              anchor: {
                from: 0,
                to: 5,
                quote: "Draft",
                before: "",
                after: " prose.",
                status: "attached" as const,
              },
            };

      await expect(session.asideAction(action)).rejects.toThrow(
        "Staging failed.",
      );
      expect(dispatched).toBe(0);
      expect(recordedStates.slice(0, 2)).toEqual(["pending", "sending"]);
      expect(
        session.getWorkingSnapshot().metadata.requests.at(-1)?.state,
      ).toBe("pending");
      expect(session.getWorkingSnapshot().text).toContain(" More.");
    }
  });

  test("keeps external recover() in full catch-up mode even when overlapping an active transaction", async () => {
    const { captureDocument } = await import("./native-document");
    const session = new DocumentSession();
    session.update({
      ready: true,
      text: "Draft.",
      metadata: createMetadata(),
      preferences: { ...defaultPreferences, autosave: false },
    });

    let releaseTransaction!: () => void;
    const transactionGate = new Promise<void>((resolve) => {
      releaseTransaction = resolve;
    });
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const operation = session.transact(async () => {
      markStarted();
      await transactionGate;
    });
    await started;
    try {
      session.model!.applySource([{ from: 6, to: 6, insert: " A." }]);
      let writes = 0;
      vi.mocked(invoke).mockImplementation(async (command) => {
        if (command === "write_recovery") {
          writes += 1;
          if (writes === 1) {
            session.model!.applySource([{ from: 9, to: 9, insert: " B." }]);
          }
        }
        return undefined;
      });
      await session.recover();
      expect(writes).toBe(2);
      expect(session.getSnapshot().text).toBe("Draft. A. B.");
      expect(session.getWorkingSnapshot().text).toBe("Draft. A. B.");
      expect(() =>
        captureDocument(session.model!.state.doc, session.getSnapshot().text),
      ).not.toThrow();
    } finally {
      releaseTransaction();
      await operation;
    }
  });

  test("releases the document while a Codex delivery hangs and settles it later", async () => {
    vi.useFakeTimers();
    for (const outcome of ["delivered", "failed"] as const) {
      const session = new DocumentSession();
      const metadata = createMetadata();
      const agent = {
        id: "codex:slow-transport",
        provider: "codex",
        sessionId: "slow-transport",
        label: "Codex",
        commandPath: "/usr/local/bin/codex",
      };
      metadata.agents.push(agent);
      metadata.defaultAgentId = agent.id;
      const existing = createConversation(
        "Draft.",
        metadata,
        { from: 0, to: 6 },
        "First note.",
        "read",
      );
      metadata.threads.push(existing.thread);
      session.update({
        ready: true,
        text: "Draft.",
        metadata,
        preferences: { ...defaultPreferences, autosave: false },
      });
      let finishTransport!: () => void;
      const durableStates: string[] = [];
      vi.mocked(invoke).mockImplementation(async (command, payload) => {
        if (command === "write_recovery")
          durableStates.push(
            (payload as { snapshot: { metadata: { requests: Array<{ state: string }> } } })
              .snapshot.metadata.requests.at(-1)?.state ?? "none",
          );
        if (command === "deliver_codex")
          await new Promise<void>((resolve, reject) => {
            finishTransport =
              outcome === "delivered"
                ? resolve
                : () => reject(new Error("The transport timed out."));
          });
        return undefined;
      });

      const comment = session.asideAction({
        kind: "comment",
        threadId: existing.thread.id,
        content: "Please check.",
      });
      await vi.advanceTimersByTimeAsync(2_000);
      await comment;
      expect(session.getWorkingSnapshot().metadata.requests.at(-1)?.state).toBe(
        "sending",
      );
      await expect(session.control("requests_list", {})).resolves.toHaveLength(1);

      finishTransport();
      await vi.advanceTimersByTimeAsync(10);
      expect(session.getWorkingSnapshot().metadata.requests.at(-1)?.state).toBe(
        outcome,
      );
      expect(durableStates.at(-1)).toBe(outcome);
    }
  });

  test("names an unregistered caller and the connected agents", async () => {
    const session = new DocumentSession();
    const text = "Draft.";
    const metadata = createMetadata();
    const agent = {
      id: "t3:thread-one",
      provider: "t3",
      sessionId: "thread-one",
      label: "T3",
      commandPath: "",
    };
    metadata.agents.push(agent);
    metadata.defaultAgentId = agent.id;
    const conversation = createConversation(
      text,
      metadata,
      { from: 0, to: text.length },
      "Check this.",
      "read",
    );
    conversation.request.binding = agent;
    metadata.threads.push(conversation.thread);
    metadata.requests.push(conversation.request);
    session.update({
      ready: true,
      text,
      metadata,
      preferences: { ...defaultPreferences, autosave: false },
    });
    const reply = () => ({
      requestId: conversation.request.id,
      messageId: crypto.randomUUID(),
      content: "Checked.",
    });

    await expect(
      session.control("conversation_reply", reply(), "claude:inferred"),
    ).rejects.toThrow(
      "claude:inferred is not connected to this document. Connected agents: t3:thread-one.",
    );
    await expect(
      session.control("conversation_reply", reply(), agent.id),
    ).resolves.toBeDefined();
  });

  test("rewrites a deleted annotation file and still refuses a replaced one", async () => {
    vi.useFakeTimers();
    const session = new DocumentSession();
    const text = "Draft.";
    const metadata = createMetadata();
    const documentHash = "a".repeat(64);
    let diskSidecarHash: string | null = "b".repeat(64);
    let diskSidecarWrites = 0;
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "read_document")
        return {
          path: "/tmp/deleted-annotations.md",
          text,
          hash: documentHash,
          sidecarHash: diskSidecarHash,
          metadata: diskSidecarHash ? { ...metadata, documentHash } : null,
        };
      if (command === "inspect_files")
        return {
          document: { hash: documentHash, sidecarHash: diskSidecarHash },
          sources: {},
        };
      if (command === "persist_document") {
        diskSidecarWrites += 1;
        diskSidecarHash = "c".repeat(64);
        return { hash: documentHash, sidecarHash: diskSidecarHash };
      }
      if (command === "delivery_receipts") return {};
      return undefined;
    });
    await session.load("/tmp/deleted-annotations.md");
    session.update({
      ready: true,
      preferences: { ...defaultPreferences, autosave: true },
    });

    diskSidecarHash = null;
    await session.checkFiles();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(diskSidecarWrites).toBe(1);
    expect(session.getSnapshot().dirty).toBe(false);
    expect(session.getSnapshot().metadata.documentId).toBe(metadata.documentId);

    diskSidecarHash = "d".repeat(64);
    await expect(session.persist()).rejects.toThrow(
      "The document annotations changed outside the app.",
    );
    expect(diskSidecarWrites).toBe(1);
  });

  test("keeps the delivery error on an abandoned aside after its hook recovers", () => {
    const documentId = crypto.randomUUID();
    const requestId = crypto.randomUUID();
    const recovered = hookConsumerSchema.parse({
      name: "t3-relay",
      target: "webhook:https://relay.example.test",
      documentId: null,
      kinds: ["request.created"],
      connected: true,
      state: "active",
      lastCursor: 9,
      failedCursor: null,
      failedEventId: null,
      failedEventKind: null,
      failedRequestId: null,
      attempts: 0,
      error: null,
      deadLetters: 1,
      deadLetterRequests: [
        { requestId, attempts: 2, error: "Webhook returned HTTP 500" },
      ],
      updatedAt: "2026-12-26T00:00:00Z",
      lastSeenAt: "2026-12-26T00:00:00Z",
    });

    for (const consumer of [
      recovered,
      { ...recovered, connected: false, state: "disconnected" as const },
    ])
      expect(
        failingConsumerForRequest([consumer], documentId, requestId),
      ).toMatchObject({
        name: "t3-relay",
        attempts: 2,
        error: "Webhook returned HTTP 500",
      });
    expect(
      failingConsumerForRequest([recovered], documentId, crypto.randomUUID()),
    ).toBeNull();
  });
});
