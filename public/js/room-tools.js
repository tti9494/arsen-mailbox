// Applies the room's store skin.
export function mountRoomTools(form, presentation) {
  if (!form.isConnected) return;
  const pane = form.closest(".chat-pane") || form.parentElement;
  if (presentation.skin?.id === "gureumsongi-study") {
    pane.dataset.storeSkin = presentation.skin.id;
    pane.dataset.storeVersion = presentation.skin.version;
  }
}
