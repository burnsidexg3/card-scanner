// "Back to Cardside": go back to the screen you came from when there is one (keeps your place in the app); otherwise open the app.
document.getElementById('back').addEventListener('click', e => {
  try { if (document.referrer && new URL(document.referrer).origin === location.origin && history.length > 1) { e.preventDefault(); history.back(); } } catch (err) {}
});
