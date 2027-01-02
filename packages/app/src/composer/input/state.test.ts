import { describe, expect, it, vi } from "vitest";
import type { ComposerAttachment } from "@/attachments/types";
import type { DraftQuote } from "@/chat-quotes/types";
import { enqueueComposerAgentMessage } from "@/composer/actions";
import { submitAgentInput } from "@/composer/submit";
import type { MessagePayload } from "@/composer/types";
import {
  applyDictationTranscript,
  computeCanStartDictation,
  hasSendableComposerContent,
  type MessageInputEnterContext,
  type MessageInputKeyboardActionKind,
  resolveActiveSendBehavior,
  resolveComposerReservedKeys,
  resolveComposerSubmitBehavior,
  resolveComposerSurfacePresentation,
  resolveComposerSurfaceText,
  resolveGlyphRailOffset,
  resolvePromptResetKey,
  resolveMessageInputEnterAction,
  resolveRetainedSelection,
  resolveShouldSubmitOnEnter,
  resolveAlternateSendAction,
  runAlternateSendAction,
  runDefaultSendAction,
  runMessageInputKeyboardAction,
  runQueueMessage,
  stopRealtimeVoice,
} from "./state";

function createDictationKeyboard({
  startsRecording,
  recording = false,
  awaitsDecision = false,
  processing = false,
}: {
  startsRecording: boolean;
  recording?: boolean;
  awaitsDecision?: boolean;
  processing?: boolean;
}) {
  let isRecording = recording;
  const actions: string[] = [];

  return {
    actions,
    press: (action: MessageInputKeyboardActionKind) =>
      runMessageInputKeyboardAction(action, {
        dictationDecision: awaitsDecision
          ? {
              retry: () => {
                actions.push("retry");
              },
              discard: () => {
                actions.push("discard");
              },
            }
          : null,
        focusInput: () => undefined,
        isDictationRecording: () => isRecording,
        isDictationProcessing: () => processing,
        startDictation: () => {
          actions.push("start");
          isRecording = startsRecording;
        },
        confirmDictationAndSend: () => {
          actions.push("confirm and send");
          isRecording = false;
        },
        cancelDictation: () => {
          actions.push("cancel");
        },
        toggleRealtimeVoice: () => {
          actions.push("voice");
        },
        isRealtimeVoiceActive: false,
        toggleRealtimeVoiceMute: () => undefined,
      }),
  };
}

describe("composer surface presentation", () => {
  it("shows only the input when no voice overlay is active", () => {
    expect(resolveComposerSurfacePresentation(false)).toEqual({
      input: { opacity: 1, pointerEvents: "auto" },
      overlay: { opacity: 0, pointerEvents: "none" },
    });
  });

  it("shows only the voice overlay while voice UI is active", () => {
    expect(resolveComposerSurfacePresentation(true)).toEqual({
      input: { opacity: 0, pointerEvents: "none" },
      overlay: { opacity: 1, pointerEvents: "auto" },
    });
  });
});

describe("computeCanStartDictation", () => {
  it("allows starting offline when host config has not disabled dictation", () => {
    expect(
      computeCanStartDictation({
        isReadyForDictation: true,
        disabled: false,
        dictationUnavailableMessage: null,
      }),
    ).toBe(true);

    expect(
      computeCanStartDictation({
        isReadyForDictation: undefined,
        disabled: false,
        dictationUnavailableMessage: null,
      }),
    ).toBe(true);
  });

  it("returns false when isReadyForDictation is explicitly false (host disabled)", () => {
    expect(
      computeCanStartDictation({
        isReadyForDictation: false,
        disabled: false,
        dictationUnavailableMessage: null,
      }),
    ).toBe(false);
  });

  it("returns false when the input is disabled", () => {
    expect(
      computeCanStartDictation({
        isReadyForDictation: true,
        disabled: true,
        dictationUnavailableMessage: null,
      }),
    ).toBe(false);
  });

  it("returns false when a dictation unavailable message is present", () => {
    expect(
      computeCanStartDictation({
        isReadyForDictation: true,
        disabled: false,
        dictationUnavailableMessage: "Microphone unavailable",
      }),
    ).toBe(false);
  });
});

describe("dictation keyboard behavior", () => {
  it("retries on dictation-toggle and discards on cancel when awaiting a failed or empty decision", () => {
    const keyboard = createDictationKeyboard({ startsRecording: true, awaitsDecision: true });
    expect(keyboard.press("voice-toggle")).toBe(true);
    expect(keyboard.press("dictation-confirm")).toBe(false);
    expect(keyboard.actions).toEqual([]);
    expect(keyboard.press("dictation-toggle")).toBe(true);
    expect(keyboard.actions).toEqual(["retry"]);
    expect(keyboard.press("dictation-cancel")).toBe(true);
    expect(keyboard.actions).toEqual(["retry", "discard"]);
  });

  it("cancels while processing and never mutates send intent on toggle, confirm, or send", () => {
    const keyboard = createDictationKeyboard({
      startsRecording: true,
      recording: true,
      processing: true,
    });
    expect(keyboard.press("dictation-toggle")).toBe(true);
    expect(keyboard.press("dictation-confirm")).toBe(true);
    expect(keyboard.press("send")).toBe(true);
    expect(keyboard.actions).toEqual([]);
    expect(keyboard.press("dictation-cancel")).toBe(true);
    expect(keyboard.actions).toEqual(["cancel"]);
  });

  it("starts dictation again after the previous dictation finishes", () => {
    const keyboard = createDictationKeyboard({ startsRecording: true });

    keyboard.press("dictation-toggle");
    keyboard.press("dictation-toggle");
    keyboard.press("dictation-toggle");

    expect(keyboard.actions).toEqual(["start", "confirm and send", "start"]);
  });

  it("can retry when starting dictation does not enter the recording state", () => {
    const keyboard = createDictationKeyboard({ startsRecording: false });

    keyboard.press("dictation-toggle");
    keyboard.press("dictation-toggle");

    expect(keyboard.actions).toEqual(["start", "start"]);
  });
});

describe("dictation transcript behavior", () => {
  it.each([false, true])(
    "keeps a blocked transcript in the draft (running: %s)",
    (isAgentRunning) => {
      const actions: string[] = [];
      applyDictationTranscript("spoken prompt", {
        value: "typed context",
        defaultSendBehavior: "queue",
        isAgentRunning,
        onQueue: () => {
          actions.push("queue");
        },
        onSubmit: () => actions.push("submit"),
        replaceText: (text) => actions.push(text),
        attachments: [],
        cwd: "/repo",
        autoSend: true,
        isSubmitDisabled: true,
      });
      expect(actions).toEqual(["typed context spoken prompt"]);
    },
  );

  it("publishes an auto-sent transcript to the composer before submitting it", () => {
    const actions: string[] = [];

    applyDictationTranscript("spoken prompt", {
      value: "typed context",
      defaultSendBehavior: "interrupt",
      isAgentRunning: false,
      onQueue: undefined,
      replaceText: (text) => actions.push(`replace:${text}`),
      onSubmit: (payload) => actions.push(`submit:${payload.text}`),
      attachments: [],
      cwd: "/repo",
      autoSend: true,
      isSubmitDisabled: false,
    });

    expect(actions).toEqual([
      "replace:typed context spoken prompt",
      "submit:typed context spoken prompt",
    ]);
  });
});

describe("composer send behavior", () => {
  it("sends immediately when queue mode cannot advance past a permission", () => {
    expect(resolveActiveSendBehavior("queue", true, true)).toBe("interrupt");
    expect(resolveActiveSendBehavior("queue", false, true)).toBe("queue");
    expect(resolveActiveSendBehavior("steer", true, true)).toBe("steer");
  });

  it("steers instead of queueing on a host without a message queue, keeping the turn", () => {
    expect(resolveActiveSendBehavior("queue", false, false)).toBe("steer");
    expect(resolveActiveSendBehavior("queue", true, false)).toBe("interrupt");
    expect(resolveActiveSendBehavior("steer", false, false)).toBe("steer");
    expect(resolveActiveSendBehavior("interrupt", false, false)).toBe("interrupt");
  });

  function actions() {
    const calls: string[] = [];
    return {
      calls,
      handleSendMessage: () => calls.push("send"),
      handleQueueMessage: () => calls.push("queue"),
      onQueue: () => undefined,
    };
  }

  it("uses Enter to interrupt and Mod+Enter to queue when interrupt is selected", () => {
    const defaultAction = actions();
    runDefaultSendAction({
      defaultSendBehavior: "interrupt",
      isAgentRunning: true,
      onQueue: defaultAction.onQueue,
      handleSendMessage: defaultAction.handleSendMessage,
      handleQueueMessage: defaultAction.handleQueueMessage,
    });

    const alternateAction = actions();
    runAlternateSendAction({
      defaultSendBehavior: "interrupt",
      isAgentRunning: true,
      onQueue: alternateAction.onQueue,
      handleSendMessage: alternateAction.handleSendMessage,
      handleQueueMessage: alternateAction.handleQueueMessage,
    });

    expect(defaultAction.calls).toEqual(["send"]);
    expect(alternateAction.calls).toEqual(["queue"]);
  });

  it("uses Enter to steer and Mod+Enter to queue when steer is selected", () => {
    const defaultAction = actions();
    runDefaultSendAction({
      defaultSendBehavior: "steer",
      isAgentRunning: true,
      onQueue: defaultAction.onQueue,
      handleSendMessage: defaultAction.handleSendMessage,
      handleQueueMessage: defaultAction.handleQueueMessage,
    });

    const alternateAction = actions();
    runAlternateSendAction({
      defaultSendBehavior: "steer",
      isAgentRunning: true,
      onQueue: alternateAction.onQueue,
      handleSendMessage: alternateAction.handleSendMessage,
      handleQueueMessage: alternateAction.handleQueueMessage,
    });

    expect(defaultAction.calls).toEqual(["send"]);
    expect(alternateAction.calls).toEqual(["queue"]);
  });

  it("uses Enter to queue and Mod+Enter to submit when queue is selected", () => {
    const defaultAction = actions();
    runDefaultSendAction({
      defaultSendBehavior: "queue",
      isAgentRunning: true,
      onQueue: defaultAction.onQueue,
      handleSendMessage: defaultAction.handleSendMessage,
      handleQueueMessage: defaultAction.handleQueueMessage,
    });

    const alternateAction = actions();
    runAlternateSendAction({
      defaultSendBehavior: "queue",
      isAgentRunning: true,
      onQueue: alternateAction.onQueue,
      handleSendMessage: alternateAction.handleSendMessage,
      handleQueueMessage: alternateAction.handleQueueMessage,
    });

    expect(defaultAction.calls).toEqual(["queue"]);
    expect(alternateAction.calls).toEqual(["send"]);
  });

  it("sends with the alternate action while no turn is running", () => {
    for (const defaultSendBehavior of ["steer", "interrupt", "queue"] as const) {
      const alternateAction = actions();
      runAlternateSendAction({
        defaultSendBehavior,
        isAgentRunning: false,
        onQueue: alternateAction.onQueue,
        handleSendMessage: alternateAction.handleSendMessage,
        handleQueueMessage: alternateAction.handleQueueMessage,
      });
      expect(alternateAction.calls).toEqual(["send"]);
    }
  });

  it("offers an alternate action only while a turn runs and the composer can queue", () => {
    const onQueue = () => undefined;
    expect(
      resolveAlternateSendAction({ defaultSendBehavior: "steer", isAgentRunning: true, onQueue }),
    ).toBe("queue");
    expect(
      resolveAlternateSendAction({
        defaultSendBehavior: "interrupt",
        isAgentRunning: true,
        onQueue,
      }),
    ).toBe("queue");
    expect(
      resolveAlternateSendAction({ defaultSendBehavior: "queue", isAgentRunning: true, onQueue }),
    ).toBe("send");
    expect(
      resolveAlternateSendAction({ defaultSendBehavior: "steer", isAgentRunning: false, onQueue }),
    ).toBeNull();
    expect(
      resolveAlternateSendAction({
        defaultSendBehavior: "queue",
        isAgentRunning: true,
        onQueue: undefined,
      }),
    ).toBeNull();
  });
});

describe("resolveMessageInputEnterAction", () => {
  function enterContext(
    overrides: Partial<MessageInputEnterContext> = {},
  ): MessageInputEnterContext {
    return {
      submitOnEnter: true,
      sendShortcut: "enter",
      shiftKey: false,
      metaKey: false,
      ctrlKey: false,
      isAgentRunning: false,
      onQueue: () => undefined,
      ...overrides,
    };
  }

  it("returns null for plain, Shift, and modifier Enter when submit on enter is disabled", () => {
    expect(resolveMessageInputEnterAction(enterContext({ submitOnEnter: false }))).toBeNull();
    expect(
      resolveMessageInputEnterAction(enterContext({ submitOnEnter: false, shiftKey: true })),
    ).toBeNull();
    expect(
      resolveMessageInputEnterAction(enterContext({ submitOnEnter: false, metaKey: true })),
    ).toBeNull();
    expect(
      resolveMessageInputEnterAction(enterContext({ submitOnEnter: false, ctrlKey: true })),
    ).toBeNull();
  });

  it("still returns null when modifier Enter sends and submit on enter is disabled", () => {
    expect(
      resolveMessageInputEnterAction(
        enterContext({ sendShortcut: "mod-enter", submitOnEnter: false, metaKey: true }),
      ),
    ).toBeNull();
    expect(
      resolveMessageInputEnterAction(
        enterContext({ sendShortcut: "mod-enter", submitOnEnter: false }),
      ),
    ).toBeNull();
  });

  it("sends on plain Enter when Enter sends", () => {
    expect(resolveMessageInputEnterAction(enterContext())).toBe("default-send");
  });

  it("returns null for Shift+Enter when Enter sends", () => {
    expect(resolveMessageInputEnterAction(enterContext({ shiftKey: true }))).toBeNull();
  });

  it("returns null for Shift+Cmd+Enter and Shift+Ctrl+Enter so Shift keeps its newline", () => {
    expect(
      resolveMessageInputEnterAction(
        enterContext({ shiftKey: true, metaKey: true, isAgentRunning: true }),
      ),
    ).toBeNull();
    expect(
      resolveMessageInputEnterAction(
        enterContext({ shiftKey: true, ctrlKey: true, isAgentRunning: true }),
      ),
    ).toBeNull();
  });

  it("sends on Cmd+Enter and Ctrl+Enter while idle even with a queue handler", () => {
    expect(resolveMessageInputEnterAction(enterContext({ metaKey: true }))).toBe("default-send");
    expect(resolveMessageInputEnterAction(enterContext({ ctrlKey: true }))).toBe("default-send");
  });

  it("queues on Cmd+Enter and Ctrl+Enter while the agent is running with a queue handler", () => {
    expect(
      resolveMessageInputEnterAction(enterContext({ metaKey: true, isAgentRunning: true })),
    ).toBe("alternate-send");
    expect(
      resolveMessageInputEnterAction(enterContext({ ctrlKey: true, isAgentRunning: true })),
    ).toBe("alternate-send");
  });

  it("sends on Cmd+Enter and Ctrl+Enter while running when no queue handler exists", () => {
    expect(
      resolveMessageInputEnterAction(
        enterContext({ metaKey: true, isAgentRunning: true, onQueue: undefined }),
      ),
    ).toBe("default-send");
    expect(
      resolveMessageInputEnterAction(
        enterContext({ ctrlKey: true, isAgentRunning: true, onQueue: undefined }),
      ),
    ).toBe("default-send");
  });

  it("returns null for plain and Shift+Enter when modifier Enter sends", () => {
    expect(resolveMessageInputEnterAction(enterContext({ sendShortcut: "mod-enter" }))).toBeNull();
    expect(
      resolveMessageInputEnterAction(enterContext({ sendShortcut: "mod-enter", shiftKey: true })),
    ).toBeNull();
  });

  it("returns null for Shift+Cmd+Enter and Shift+Ctrl+Enter when modifier Enter sends", () => {
    expect(
      resolveMessageInputEnterAction(
        enterContext({ sendShortcut: "mod-enter", shiftKey: true, metaKey: true }),
      ),
    ).toBeNull();
    expect(
      resolveMessageInputEnterAction(
        enterContext({ sendShortcut: "mod-enter", shiftKey: true, ctrlKey: true }),
      ),
    ).toBeNull();
  });

  it("sends on Cmd+Enter and Ctrl+Enter while idle when modifier Enter sends", () => {
    expect(
      resolveMessageInputEnterAction(enterContext({ sendShortcut: "mod-enter", metaKey: true })),
    ).toBe("default-send");
    expect(
      resolveMessageInputEnterAction(enterContext({ sendShortcut: "mod-enter", ctrlKey: true })),
    ).toBe("default-send");
  });

  it("uses the default action on modifier Enter while running when modifier Enter sends", () => {
    expect(
      resolveMessageInputEnterAction(
        enterContext({ sendShortcut: "mod-enter", metaKey: true, isAgentRunning: true }),
      ),
    ).toBe("default-send");
    expect(
      resolveMessageInputEnterAction(
        enterContext({ sendShortcut: "mod-enter", ctrlKey: true, isAgentRunning: true }),
      ),
    ).toBe("default-send");
  });

  describe("composed with the send actions", () => {
    function actions() {
      const calls: string[] = [];
      return {
        calls,
        handleSendMessage: () => calls.push("send"),
        handleQueueMessage: () => calls.push("queue"),
        onQueue: () => undefined,
      };
    }

    function resolveCommandEnterToSendModifierEnter() {
      return resolveMessageInputEnterAction(
        enterContext({ sendShortcut: "mod-enter", metaKey: true, isAgentRunning: true }),
      );
    }

    it("queues through the default send action when queue behavior is selected and the agent is running", () => {
      const sendAction = actions();

      expect(resolveCommandEnterToSendModifierEnter()).toBe("default-send");

      runDefaultSendAction({
        defaultSendBehavior: "queue",
        isAgentRunning: true,
        onQueue: sendAction.onQueue,
        handleSendMessage: sendAction.handleSendMessage,
        handleQueueMessage: sendAction.handleQueueMessage,
      });

      expect(sendAction.calls).toEqual(["queue"]);
    });

    it("sends through the default send action when queue behavior is selected and the agent is idle", () => {
      const sendAction = actions();

      expect(
        resolveMessageInputEnterAction(
          enterContext({ sendShortcut: "mod-enter", metaKey: true, isAgentRunning: false }),
        ),
      ).toBe("default-send");

      runDefaultSendAction({
        defaultSendBehavior: "queue",
        isAgentRunning: false,
        onQueue: sendAction.onQueue,
        handleSendMessage: sendAction.handleSendMessage,
        handleQueueMessage: sendAction.handleQueueMessage,
      });

      expect(sendAction.calls).toEqual(["send"]);
    });

    it.each([{ defaultSendBehavior: "steer" }, { defaultSendBehavior: "interrupt" }] as const)(
      "sends through the default send action when $defaultSendBehavior behavior is selected and the agent is running",
      ({ defaultSendBehavior }) => {
        const sendAction = actions();

        expect(resolveCommandEnterToSendModifierEnter()).toBe("default-send");

        runDefaultSendAction({
          defaultSendBehavior,
          isAgentRunning: true,
          onQueue: sendAction.onQueue,
          handleSendMessage: sendAction.handleSendMessage,
          handleQueueMessage: sendAction.handleQueueMessage,
        });

        expect(sendAction.calls).toEqual(["send"]);
      },
    );
  });
});

describe("stopRealtimeVoice", () => {
  it("keeps voice mode active when the running agent refuses cancellation", async () => {
    const cancellationError = new Error("active run cancellation was not acknowledged");
    const cancelAgent = vi.fn().mockRejectedValue(cancellationError);
    const stopVoice = vi.fn().mockResolvedValue(undefined);

    await expect(
      stopRealtimeVoice({
        voice: { stopVoice },
        isRealtimeVoiceForCurrentAgent: true,
        isAgentRunning: true,
        client: { cancelAgent },
        voiceAgentId: "agent-1",
      }),
    ).rejects.toBe(cancellationError);

    expect(stopVoice).not.toHaveBeenCalled();
  });

  it("stops voice mode after the running agent acknowledges cancellation", async () => {
    const calls: string[] = [];

    await stopRealtimeVoice({
      voice: {
        stopVoice: async () => {
          calls.push("stop voice");
        },
      },
      isRealtimeVoiceForCurrentAgent: true,
      isAgentRunning: true,
      client: {
        cancelAgent: async () => {
          calls.push("cancel agent");
        },
      },
      voiceAgentId: "agent-1",
    });

    expect(calls).toEqual(["cancel agent", "stop voice"]);
  });
});

describe("composer surface text", () => {
  it("measures a new nonempty replacement before it reaches the editing handle", () => {
    const replacement = {
      kind: "replace" as const,
      key: "draft:2",
      documentKey: "draft",
      text: "First\nSecond\nThird",
    };
    expect(resolveComposerSurfaceText("Short draft", replacement, "draft:1")).toBe(
      replacement.text,
    );
  });

  it("keeps live typing once the replacement is applied", () => {
    const replacement = {
      kind: "replace" as const,
      key: "draft:2",
      documentKey: "draft",
      text: "First\nSecond\nThird",
    };
    expect(resolveComposerSurfaceText("Edited live draft", replacement, "draft:2")).toBe(
      "Edited live draft",
    );
  });

  it("keeps the live buffer when the initial publication is already applied", () => {
    const replacement = {
      kind: "initial" as const,
      key: "draft:0",
      documentKey: "draft",
      text: "Stale publication",
    };
    expect(resolveComposerSurfaceText("Live edited draft", replacement, "draft:0")).toBe(
      "Live edited draft",
    );
  });
});

describe("prompt reset key", () => {
  it("reloads the editor, dropping its undo history, when a draft loads", () => {
    const hydrated = {
      kind: "hydrated" as const,
      key: "agent:1",
      documentKey: "agent",
      text: "Saved draft",
    };
    expect(resolvePromptResetKey("agent:0", hydrated)).toBe("agent:1");
  });

  it("keeps undo history when the composer rewrites the text being edited", () => {
    const replaced = {
      kind: "replace" as const,
      key: "agent:2",
      documentKey: "agent",
      text: "Rewritten",
    };
    expect(resolvePromptResetKey("agent:1", replaced)).toBe("agent:1");
  });
});

describe("retained selection", () => {
  it("keeps a caret that fits and clamps one that no longer does", () => {
    expect(resolveRetainedSelection({ start: 4, end: 17 }, 40)).toEqual({ start: 4, end: 17 });
    expect(resolveRetainedSelection({ start: 4, end: 17 }, 10)).toEqual({ start: 4, end: 10 });
    expect(resolveRetainedSelection({ start: 12, end: 17 }, 10)).toEqual({ start: 10, end: 10 });
    expect(resolveRetainedSelection({ start: -1, end: 3 }, 10)).toEqual({ start: 0, end: 3 });
  });
});

describe("fullscreen glyph rail", () => {
  it.each([
    { controlSize: 28, glyphIconSize: 16 },
    { controlSize: 44, glyphIconSize: 20 },
  ])("puts the visible fullscreen edge on the text rail ($controlSize)", (geometry) => {
    const offset = resolveGlyphRailOffset(geometry);
    // Maximize2 and Minimize2 reach x21 in a 24-unit viewBox, with a 2-unit stroke.
    const inkInset =
      (geometry.controlSize - geometry.glyphIconSize) / 2 + (geometry.glyphIconSize * 2) / 24;
    expect(offset + inkInset).toBeCloseTo(0);
  });
});

const SAMPLE_ATTACHMENT: ComposerAttachment = {
  kind: "image",
  metadata: {
    id: "img-1",
    mimeType: "image/png",
    storageType: "web-indexeddb",
    storageKey: "img-1",
    byteSize: 128,
    createdAt: 1,
  },
};

describe("hasSendableComposerContent", () => {
  it("treats text, attachments, or external content such as draft comments as sendable", () => {
    expect(
      hasSendableComposerContent({ hasText: false, attachments: [], hasExternalContent: false }),
    ).toBe(false);
    expect(
      hasSendableComposerContent({ hasText: true, attachments: [], hasExternalContent: false }),
    ).toBe(true);
    expect(
      hasSendableComposerContent({
        hasText: false,
        attachments: [SAMPLE_ATTACHMENT],
        hasExternalContent: false,
      }),
    ).toBe(true);
    expect(
      hasSendableComposerContent({ hasText: false, attachments: [], hasExternalContent: true }),
    ).toBe(true);
  });
});

describe("runQueueMessage", () => {
  it("queues when the text input is empty but external content (e.g. comments) is present", () => {
    const events: string[] = [];
    const payloads: MessagePayload[] = [];

    runQueueMessage({
      value: "   ",
      attachments: [],
      hasExternalContent: true,
      cwd: "/repo",
      onQueue: (payload) => {
        events.push("queue");
        payloads.push(payload);
      },
      replaceText: (text) => events.push(`replace:${text}`),
      onMinimizeHeight: () => events.push("minimize"),
      exitFullscreen: () => events.push("exit-fullscreen"),
    });

    expect(payloads).toEqual([{ text: "", attachments: [], cwd: "/repo" }]);
    expect(events).toEqual(["exit-fullscreen", "queue", "replace:", "minimize"]);
  });

  it("ignores empty input when there are no attachments or external content", () => {
    const onQueue = vi.fn();
    const replaceText = vi.fn();
    const onMinimizeHeight = vi.fn();
    const exitFullscreen = vi.fn();

    runQueueMessage({
      value: "   ",
      attachments: [],
      hasExternalContent: false,
      cwd: "/repo",
      onQueue,
      replaceText,
      onMinimizeHeight,
      exitFullscreen,
    });

    expect(onQueue).not.toHaveBeenCalled();
    expect(replaceText).not.toHaveBeenCalled();
    expect(onMinimizeHeight).not.toHaveBeenCalled();
    expect(exitFullscreen).not.toHaveBeenCalled();
  });

  it("does nothing when no queue handler is provided", () => {
    const replaceText = vi.fn();
    const onMinimizeHeight = vi.fn();
    const exitFullscreen = vi.fn();

    runQueueMessage({
      value: "follow up",
      attachments: [],
      hasExternalContent: true,
      cwd: "/repo",
      onQueue: undefined,
      replaceText,
      onMinimizeHeight,
      exitFullscreen,
    });

    expect(replaceText).not.toHaveBeenCalled();
    expect(onMinimizeHeight).not.toHaveBeenCalled();
    expect(exitFullscreen).not.toHaveBeenCalled();
  });

  it("trims text and forwards attachments when queuing text messages", () => {
    const payloads: MessagePayload[] = [];

    runQueueMessage({
      value: "  queue this  ",
      attachments: [SAMPLE_ATTACHMENT],
      hasExternalContent: false,
      cwd: "/repo",
      onQueue: (payload) => {
        payloads.push(payload);
      },
      replaceText: () => undefined,
      onMinimizeHeight: () => undefined,
      exitFullscreen: () => undefined,
    });

    expect(payloads).toEqual([
      { text: "queue this", attachments: [SAMPLE_ATTACHMENT], cwd: "/repo" },
    ]);
  });

  it("keeps the text when the queue handler rejects a plugin command with attachments", () => {
    const replaceText = vi.fn();
    const onMinimizeHeight = vi.fn();
    const onQueue = vi.fn(() => false as const);
    runQueueMessage({
      value: "/picture this",
      attachments: [SAMPLE_ATTACHMENT],
      hasExternalContent: false,
      cwd: "/repo",
      onQueue,
      replaceText,
      onMinimizeHeight,
      exitFullscreen: vi.fn(),
    });
    expect(onQueue).toHaveBeenCalledWith({
      text: "/picture this",
      attachments: [SAMPLE_ATTACHMENT],
      cwd: "/repo",
    });
    expect(replaceText).not.toHaveBeenCalled();
    expect(onMinimizeHeight).not.toHaveBeenCalled();
  });

  it("queues comment-only drafts via Cmd+Enter while the agent is running", async () => {
    let draftComments: readonly DraftQuote[] = [
      {
        id: "comment-1",
        text: "Selected line",
        role: "assistant",
        comment: { body: "Please adjust this" },
      },
    ];
    const sendAgentMessage = vi.fn(async () => ({}));
    const client = {
      sendAgentMessage,
      isRelayed: false,
      getLastServerInfoMessage: () => null,
      uploadFile: vi.fn(),
      switchAgentProvider: () => Promise.reject(new Error("Unexpected provider switch")),
      switchAgentProviderAndSendLegacy: () =>
        Promise.reject(new Error("Unexpected provider switch")),
      listAgentQueue: async () => ({ items: [] }),
    };
    const submitMessage = vi.fn();
    let submission: ReturnType<typeof submitAgentInput> | undefined;
    const onQueue = (payload: MessagePayload) => {
      submission = submitAgentInput({
        message: payload.text,
        attachments: payload.attachments,
        quotes: {
          read: () => draftComments,
          clear: () => {
            draftComments = [];
          },
          restore: (entries) => {
            draftComments = entries;
          },
        },
        isAgentRunning: true,
        canSubmit: true,
        queueMessage: ({ message, attachments }) =>
          enqueueComposerAgentMessage({ client, agentId: "agent-1", text: message, attachments }),
        submitMessage,
        clearDraft: vi.fn(),
        setUserInput: vi.fn(),
        setAttachments: vi.fn(),
        getDraftRevision: () => 0,
        setSendError: vi.fn(),
        setIsProcessing: vi.fn(),
      });
    };

    const enterAction = resolveMessageInputEnterAction({
      submitOnEnter: true,
      sendShortcut: "enter",
      shiftKey: false,
      metaKey: true,
      ctrlKey: false,
      isAgentRunning: true,
      onQueue,
    });
    expect(enterAction).toBe("alternate-send");

    const sendCalls: string[] = [];
    runAlternateSendAction({
      defaultSendBehavior: "steer",
      isAgentRunning: true,
      onQueue,
      handleSendMessage: () => sendCalls.push("send"),
      handleQueueMessage: () =>
        runQueueMessage({
          value: "",
          attachments: [],
          hasExternalContent: draftComments.length > 0,
          cwd: "/repo",
          onQueue,
          replaceText: () => undefined,
          onMinimizeHeight: () => undefined,
          exitFullscreen: () => undefined,
        }),
    });

    await expect(submission).resolves.toBe("queued");
    expect(sendCalls).toEqual([]);
    expect(submitMessage).not.toHaveBeenCalled();
    expect(draftComments).toEqual([]);
    expect(sendAgentMessage).toHaveBeenCalledTimes(1);
    expect(sendAgentMessage).toHaveBeenCalledWith(
      "agent-1",
      "> Comment 1 · Assistant\n> Selected text:\n> > Selected line\n>\n> Please adjust this",
      { activeTurnBehavior: "queue", messageId: expect.any(String), attachments: [] },
    );
  });
});

describe("resolveComposerSubmitBehavior", () => {
  it("sets submitBehavior to submit only on non-web desktop when Enter sends", () => {
    expect(resolveComposerSubmitBehavior(true, "enter", false)).toBe("submit");
    expect(resolveComposerSubmitBehavior(true, "enter", true)).toBeUndefined();
    expect(resolveComposerSubmitBehavior(true, "mod-enter", false)).toBeUndefined();
    expect(resolveComposerSubmitBehavior(false, "enter", false)).toBeUndefined();
  });
});

describe("resolveShouldSubmitOnEnter", () => {
  it("enables Enter-to-send for desktop web and GPUI when a hardware keyboard is present", () => {
    expect(
      resolveShouldSubmitOnEnter({
        supportsConfigurableComposerSendKeys: true,
        hasHardwareKeyboard: true,
        isElectron: false,
      }),
    ).toBe(true);
  });

  it("enables Enter-to-send for Electron even when pointer/hardware presence reports false", () => {
    expect(
      resolveShouldSubmitOnEnter({
        supportsConfigurableComposerSendKeys: true,
        hasHardwareKeyboard: false,
        isElectron: true,
      }),
    ).toBe(true);
  });

  it("keeps Enter as newline on touch-only web without a hardware keyboard", () => {
    expect(
      resolveShouldSubmitOnEnter({
        supportsConfigurableComposerSendKeys: true,
        hasHardwareKeyboard: false,
        isElectron: false,
      }),
    ).toBe(false);
  });

  it("disables configurable Enter-to-send on native iOS/Android regardless of width or keyboard", () => {
    expect(
      resolveShouldSubmitOnEnter({
        supportsConfigurableComposerSendKeys: false,
        hasHardwareKeyboard: true,
        isElectron: false,
      }),
    ).toBe(false);
    expect(
      resolveShouldSubmitOnEnter({
        supportsConfigurableComposerSendKeys: false,
        hasHardwareKeyboard: false,
        isElectron: false,
      }),
    ).toBe(false);
  });
});

describe("resolveComposerReservedKeys", () => {
  it("adds Mod+Enter whenever submitOnEnter is enabled and preserves caller keys", () => {
    expect(
      resolveComposerReservedKeys({
        callerReservedKeys: ["ArrowUp"],
        submitOnEnter: true,
        sendShortcut: "enter",
        isAgentRunning: false,
        onQueue: undefined,
      }),
    ).toEqual(["ArrowUp", "Mod+Enter"]);

    expect(
      resolveComposerReservedKeys({
        callerReservedKeys: ["ArrowUp", "ArrowDown", "Tab", "Enter", "Escape"],
        submitOnEnter: true,
        sendShortcut: "mod-enter",
        isAgentRunning: true,
        onQueue: () => undefined,
      }),
    ).toEqual(["ArrowUp", "ArrowDown", "Tab", "Enter", "Escape", "Mod+Enter"]);
  });

  it("omits Mod+Enter when submitOnEnter is disabled and avoids duplicating an existing entry", () => {
    const base = ["ArrowUp", "Mod+Enter"] as const;
    expect(
      resolveComposerReservedKeys({
        callerReservedKeys: base,
        submitOnEnter: true,
        sendShortcut: "enter",
        isAgentRunning: true,
        onQueue: () => undefined,
      }),
    ).toBe(base);

    expect(
      resolveComposerReservedKeys({
        callerReservedKeys: ["ArrowUp"],
        submitOnEnter: false,
        sendShortcut: "enter",
        isAgentRunning: true,
        onQueue: () => undefined,
      }),
    ).toEqual(["ArrowUp"]);

    expect(
      resolveComposerReservedKeys({
        callerReservedKeys: undefined,
        submitOnEnter: false,
        sendShortcut: "mod-enter",
        isAgentRunning: false,
        onQueue: undefined,
      }),
    ).toEqual([]);
  });
});
