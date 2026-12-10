/*
 * Democracy.io embed helper: https://democracy.io/embed-code
 *
 * Sizes each embedded Democracy.io form to fit its content, and scrolls the
 * form back into view when it moves to its next step or shows an error.
 * Optional: without this script the iframe keeps the height you gave it and
 * scrolls inside. Safe to include more than once, or to host yourself.
 */
(function () {
  if (window.__democracyIoEmbed) return;
  window.__democracyIoEmbed = true;

  function originOf(src) {
    try {
      var u = new URL(src, location.href);
      // http:// and www. forms are redirected to https://democracy.io, where the form really runs.
      if (/^(www\.)?democracy\.io$/i.test(u.hostname)) return "https://democracy.io";
      return u.origin;
    } catch (e) {
      return null;
    }
  }

  function isForm(frame) {
    return /[?&]embed=1(&|#|$)/.test(frame.src || "");
  }

  function frameFor(source) {
    var frames = document.getElementsByTagName("iframe");
    for (var i = 0; i < frames.length; i++) if (frames[i].contentWindow === source) return frames[i];
    return null;
  }

  function smooth() {
    return !(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  }

  window.addEventListener("message", function (e) {
    var d = e.data;
    if (!d || typeof d.type !== "string" || d.type.indexOf("democracy-io:") !== 0) return;
    var frame = frameFor(e.source);
    // Only our own forms, and only messages from the page the iframe actually shows.
    if (!frame || !isForm(frame) || originOf(frame.src) !== e.origin) return;
    var top = frame.getBoundingClientRect().top;
    if (d.type === "democracy-io:height") {
      var h = Number(d.height);
      if (h > 0 && h < 20000) frame.style.height = Math.ceil(h) + "px";
    } else if (d.type === "democracy-io:navigate") {
      if (top < 0 || top > window.innerHeight * 0.6) frame.scrollIntoView({ block: "start", behavior: smooth() ? "smooth" : "auto" });
    } else if (d.type === "democracy-io:scroll") {
      var y = Number(d.top);
      if (!(y >= 0)) return;
      var target = top + y;
      if (target < 16 || target > window.innerHeight - 80) {
        window.scrollTo({ top: window.pageYOffset + target - 24, behavior: smooth() ? "smooth" : "auto" });
      }
    }
  });

  // A form may have reported its height before this script loaded: ask again.
  function ping() {
    var frames = document.getElementsByTagName("iframe");
    for (var i = 0; i < frames.length; i++) {
      var f = frames[i];
      var o = isForm(f) && originOf(f.src);
      if (o && f.contentWindow) f.contentWindow.postMessage({ type: "democracy-io:ping" }, o);
    }
  }
  ping();
  if (document.readyState !== "complete") window.addEventListener("load", ping);
})();
