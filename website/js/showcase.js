/* global document */
(function () {
  'use strict';

  // 仅让作品和改片录屏互斥，模板库的静音预览独立运行。
  const videos = document.querySelectorAll('#showcase video');
  for (const video of videos) {
    video.addEventListener('play', () => {
      for (const other of videos) {
        if (other !== video && !other.paused) other.pause();
      }
    });
  }
})();
