import type { PluginClientContext } from "@getpaseo/plugin/client";
import { DecisionDockedCard } from "./client/decision-card.js";
import { initDecisionStore } from "./client/decision-store.js";

export default function contribute(client: PluginClientContext) {
  const cleanups: Array<() => void | Promise<void>> = [];

  cleanups.push(initDecisionStore(client));

  if (typeof client.addChatDockedItem === "function") {
    cleanups.push(
      client.addChatDockedItem({
        id: "decision-card",
        Component: DecisionDockedCard,
      }),
    );
  }

  return () => {
    for (const stop of cleanups) {
      void stop();
    }
  };
}
