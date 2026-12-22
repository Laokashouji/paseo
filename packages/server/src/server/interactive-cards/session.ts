import { getErrorMessage } from "@getpaseo/protocol/error-utils";
import type { SessionInboundMessage, SessionOutboundMessage } from "@getpaseo/protocol/messages";
import type { CardRequestContext, InteractiveCardsService } from "./service.js";

export type InteractiveCardsSessionRequest = Extract<
  SessionInboundMessage,
  {
    type:
      | "agent.cards.list.request"
      | "agent.cards.resolve_source.request"
      | "agent.cards.submit.request";
  }
>;

export async function handleInteractiveCardsSessionMessage(
  service: InteractiveCardsService | null | undefined,
  msg: InteractiveCardsSessionRequest,
  send: (response: SessionOutboundMessage) => void,
  context: CardRequestContext = {},
): Promise<void> {
  if (msg.type === "agent.cards.list.request") {
    if (!service) {
      send({
        type: "agent.cards.list.response",
        payload: {
          requestId: msg.requestId,
          agentId: msg.agentId,
          views: [],
          inlineBlockKeys: [],
          actions: [],
          error: "Interactive cards service is not available on this host.",
        },
      });
      return;
    }
    try {
      const snapshot = await service.listAgentCards(msg.agentId);
      send({
        type: "agent.cards.list.response",
        payload: {
          requestId: msg.requestId,
          agentId: msg.agentId,
          views: snapshot.views,
          inlineBlockKeys: snapshot.inlineBlockKeys,
          actions: snapshot.actions,
          error: null,
        },
      });
    } catch (err) {
      send({
        type: "agent.cards.list.response",
        payload: {
          requestId: msg.requestId,
          agentId: msg.agentId,
          views: [],
          inlineBlockKeys: [],
          actions: [],
          error: getErrorMessage(err),
        },
      });
    }
    return;
  }

  if (msg.type === "agent.cards.resolve_source.request") {
    if (!service) {
      send({
        type: "agent.cards.resolve_source.response",
        payload: {
          requestId: msg.requestId,
          agentId: msg.agentId,
          ok: false,
          error: "Interactive cards service is not available on this host.",
        },
      });
      return;
    }
    try {
      const outcome = await service.resolveSource({
        agentId: msg.agentId,
        itemType: msg.itemType,
        source: msg.source,
        chartType: msg.chartType,
        columns: msg.columns,
        allowsPath: context.allowsPath,
      });
      if (!outcome.ok) {
        send({
          type: "agent.cards.resolve_source.response",
          payload: {
            requestId: msg.requestId,
            agentId: msg.agentId,
            ok: false,
            error: outcome.error,
          },
        });
        return;
      }
      send({
        type: "agent.cards.resolve_source.response",
        payload: {
          requestId: msg.requestId,
          agentId: msg.agentId,
          ok: true,
          resolved: outcome.resolved,
          ...(outcome.truncated ? { truncated: true } : {}),
          ...(outcome.sourceLabel ? { sourceLabel: outcome.sourceLabel } : {}),
          error: null,
        },
      });
    } catch (err) {
      send({
        type: "agent.cards.resolve_source.response",
        payload: {
          requestId: msg.requestId,
          agentId: msg.agentId,
          ok: false,
          error: getErrorMessage(err),
        },
      });
    }
    return;
  }

  if (!service) {
    send({
      type: "agent.cards.submit.response",
      payload: {
        requestId: msg.requestId,
        agentId: msg.agentId,
        cardKey: msg.cardKey,
        ok: false,
        code: "not_found",
        error: "Interactive cards service is not available on this host.",
      },
    });
    return;
  }

  try {
    const result = await service.submitCardAction(
      {
        agentId: msg.agentId,
        cardKey: msg.cardKey,
        actionId: msg.actionId,
        page: msg.page,
        values: msg.values,
        expectedVersion: msg.expectedVersion,
        clientMessageId: msg.clientMessageId,
        confirmed: msg.confirmed,
      },
      context,
    );
    send({
      type: "agent.cards.submit.response",
      payload: {
        requestId: msg.requestId,
        agentId: msg.agentId,
        cardKey: msg.cardKey,
        ok: result.ok,
        ...(result.action ? { action: result.action } : {}),
        ...(result.view ? { view: result.view } : {}),
        ...(result.code ? { code: result.code } : {}),
        ...(result.fieldErrors ? { fieldErrors: result.fieldErrors } : {}),
        error: result.error ?? null,
      },
    });
  } catch (err) {
    send({
      type: "agent.cards.submit.response",
      payload: {
        requestId: msg.requestId,
        agentId: msg.agentId,
        cardKey: msg.cardKey,
        ok: false,
        code: "delivery_failed",
        error: getErrorMessage(err),
      },
    });
  }
}
