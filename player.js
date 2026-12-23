const PLAYER_ORIGIN = 'https://www.tiktok.com';

export function createPlayer(container, videoId, { title, active, onReady, onStateChange, onTime, onFail }) {
  let iframe = null;
  let playing = false;
  let isActive = active;
  let tries = 0;
  let unmutes = 0;
  let timer = null;

  function send(type) {
    iframe.contentWindow?.postMessage({ 'x-tiktok-player': true, type }, PLAYER_ORIGIN);
  }

  function mount() {
    iframe?.remove();
    playing = false;
    tries += 1;
    iframe = document.createElement('iframe');
    iframe.allow = 'autoplay; fullscreen; encrypted-media';
    iframe.title = title;
    iframe.src = `${PLAYER_ORIGIN}/player/v1/${encodeURIComponent(videoId)}?autoplay=1&rel=0&controls=0&loop=1`;
    container.append(iframe);
    // A refused load sends no message at all, so 3 s of silence means: load it again, at most twice.
    timer = setTimeout(() => (tries < 3 ? mount() : onFail()), 3000);
  }

  function handleMessage(e) {
    if (e.origin !== PLAYER_ORIGIN || e.source !== iframe.contentWindow || !e.data) return;
    const { type, value } = e.data;
    if (type === 'onPlayerReady') {
      clearTimeout(timer);
      onReady();
    } else if (type === 'onPlayerError') {
      clearTimeout(timer);
      onFail();
    } else if (type === 'onMute') {
      // A video that was loaded early mutes itself again about 0.2 s after it starts to play.
      if (value && isActive && ++unmutes <= 3) send('unMute');
    } else if (type === 'onCurrentTime') {
      if (Number.isFinite(value?.currentTime)) onTime(value.currentTime, value.duration);
    } else if (type === 'onStateChange') {
      playing = value === 1;
      if (playing) send(isActive ? 'unMute' : 'pause');
      onStateChange(value);
    }
  }

  addEventListener('message', handleMessage);
  mount();

  return {
    activate() {
      isActive = true;
      unmutes = 0;
      send('play');
      if (playing) send('unMute');
    },
    deactivate() {
      isActive = false;
      send('pause');
    },
    play() {
      send('play');
    },
    pause() {
      send('pause');
    },
    destroy() {
      clearTimeout(timer);
      removeEventListener('message', handleMessage);
      iframe.remove();
    },
  };
}
