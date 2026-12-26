/* joinwestpeek.com/nye/reply: the goal owner says yes or not now to one offer of help. The one-time
 * token comes from their email link. Nothing is answered until a button is pressed, so a mail scanner
 * that opens the link answers nothing. */
(function () {
  var box = document.querySelector('[data-reply]');
  if (!box) return;
  var status = box.querySelector('[data-reply-status]');
  var buttons = box.querySelector('[data-reply-buttons]');
  var ask = box.querySelector('[data-reply-ask]');
  var params = new URLSearchParams(location.hash.slice(1) || location.search);
  var token = params.get('token') || params.get('t') || (history.state && history.state.token) || '';
  // The address bar and any screenshot of it stop carrying the token; a reload still has it.
  if (token) history.replaceState({ token: token }, '', location.pathname);

  function finish(text) { buttons.hidden = true; ask.hidden = true; status.textContent = text; }
  var BAD_LINK = 'This link is not complete or is no longer open. Reply to the email we sent you and we\u2019ll sort it out.';
  if (!token) { finish(BAD_LINK); return; }

  Array.prototype.forEach.call(buttons.querySelectorAll('[data-reply-answer]'), function (button) {
    button.addEventListener('click', function () {
      var answer = button.getAttribute('data-reply-answer');
      var all = buttons.querySelectorAll('button');
      Array.prototype.forEach.call(all, function (b) { b.disabled = true; });
      status.textContent = 'Sending\u2026';
      var retry = function () {
        Array.prototype.forEach.call(all, function (b) { b.disabled = false; });
        status.textContent = 'That did not go through. Please try again, or reply to the email we sent you.';
      };
      fetch('/api/nye-goal', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ kind: 'reply', token: token, answer: answer }) })
        .then(function (r) {
          return r.json().then(function (body) {
            if (r.status === 200 && body.ok === true && body.answer === answer) finish(answer === 'yes' ? 'Great. Scooter will introduce you by email.' : 'No problem. Nothing else happens.');
            else if (body.error === 'already_answered') finish('You already answered this one. Nothing changed.');
            else if (body.error === 'offer_not_found') finish(BAD_LINK);
            else retry();
          });
        })
        .catch(retry);
    });
  });
}());
