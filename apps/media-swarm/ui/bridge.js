// The standalone app gives the page window.mediaSwarm. In Nebula the page is a frame, and asks the page around it instead.
if (!window.mediaSwarm && window.parent !== window) {
  document.documentElement.classList.add('in-nebula');
  const waiting = new Map(), handlers = {};
  let next = 0;
  const post = message => window.parent.postMessage({mediaSwarm: true, ...message}, '*'); // Nebula's own page has no origin to name
  const listen = kind => handler => { handlers[kind] = handler; };
  window.mediaSwarm = {
    request: (method, ...args) => new Promise((done, fail) => { const id = ++next; waiting.set(id, {done, fail}); post({type: 'request', id, method, args}); }),
    onUpdate: listen('update'), onLibrary: listen('library'), onTv: listen('tv'), onStopped: listen('stopped'), onCommand: listen('command'),
    ready: () => post({type: 'ready'})
  };
  addEventListener('message', async event => {
    if (event.source !== window.parent || !event.data?.nebulaMediaSwarm) return;
    const {type, id, value, error, kind, op, args} = event.data;
    if (type === 'reply') { const asked = waiting.get(id); waiting.delete(id); if (error) asked?.fail(Error(error)); else asked?.done(value); }
    if (type === 'event') handlers[kind]?.(value);
    if (type === 'command') try { post({type: 'command-reply', id, value: await handlers.command(op, args) ?? null}); } catch (problem) { post({type: 'command-reply', id, error: problem.message}); }
  });
}
