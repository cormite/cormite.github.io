'use strict';

(function bootstrapSite(global) {
  const utils = global.__SITE_UTILS || {};
  const render = global.__SITE_RENDER || {};
  const interactions = global.__SITE_INTERACTIONS || {};

  const { onReady } = utils;
  const { detectLanguage, setCurrentLanguage } = render;
  const { enhanceUi, refreshAnimatedUi } = interactions;

  if (!onReady || !detectLanguage || !setCurrentLanguage || !enhanceUi || !refreshAnimatedUi) {
    throw new Error('Site bootstrap dependencies are missing');
  }

  // Pages are pre-rendered at build time, so the HTML already holds the content in its language. A failure while
  // adding interactivity must never rewrite that content: report it and leave the page readable.
  function bootstrap() {
    setCurrentLanguage(detectLanguage());
    try {
      enhanceUi();
    } catch (error) {
      console.error('Site enhancement failed:', error);
      refreshAnimatedUi();
    }
  }

  onReady(bootstrap);
}(globalThis));
