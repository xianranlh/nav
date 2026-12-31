/* Stable app.js entry point; feature modules own their state and listeners. */
window.AIUIFactory = function (ctx) {
  let settings = null;
  let council = null;

  const UIAI = window.createAIChatUI(ctx, {
    openSettings: () => settings?.openAISettings?.(),
    getCouncil: () => council,
  });

  if (typeof window.createAICouncilUI === "function") {
    const panel = ctx.$("#ai-panel");
    council = window.createAICouncilUI({
      $: ctx.$,
      $$: ctx.$$,
      toast: ctx.toast,
      escapeHtml: ctx.escapeHtml,
      panel,
      messagesEl: ctx.$("#ai-messages"),
      renderAssistantContent: UIAI.renderAssistantContent,
      renderMessages: UIAI.renderMessages,
      msgActionsHtml: UIAI.msgActionsHtml,
      formatAIError: UIAI.formatAIError,
      scrollToBottom: UIAI.scrollToBottom,
      getAbortSignal: UIAI.getAbortSignal,
    });
    panel?.addEventListener("ai:council-change", () => UIAI.syncComposer());
  }

  const UIArchive = window.createAIArchiveUI({ ...ctx, UIAI });
  settings = window.createAISettingsUI({ ...ctx, UIAI });
  window.AIWorkspace = window.AIGenerationFactory({ ...ctx, UIAI, UIArchive });
  window.createAIConversationLayout({ ...ctx, UIAI, UIArchive });
  council?.syncState?.();

  return { UIAI, UIArchive };
};
