/*
 * Democracy.io embed helper: https://democracy.io/embed-code
 *
 * Sizes each embedded Democracy.io form to fit its content, and scrolls the
 * form back into view when it moves to its next step. Optional: without this
 * script the iframe keeps the height you gave it and scrolls inside.
 */
(function () {
  if (window.__democracyIoEmbed) return;
  window.__democracyIoEmbed = true;

  var script = document.currentScript;
  var origin = "";
  try {
    origin = new URL(script && script.src ? script.src : "https://democracy.io").origin;
  } catch (e) {
    origin = "https://democracy.io";
  }

  function frameFor(source) {
    var frames = document.getElementsByTagName("iframe");
    for (var i = 0; i < frames.length; i++) if (frames[i].contentWindow === source) return frames[i];
    return null;
  }

  window.addEventListener("message", function (e) {
    if (e.origin !== origin || !e.data || typeof e.data.type !== "string") return;
    var frame = frameFor(e.source);
    if (!frame) return;
    if (e.data.type === "democracy-io:height") {
      var h = Number(e.data.height);
      if (h > 0 && h < 20000) frame.style.height = Math.ceil(h) + "px";
    } else if (e.data.type === "democracy-io:navigate") {
      var top = frame.getBoundingClientRect().top;
      if (top < 0 || top > window.innerHeight * 0.6) {
        var reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        frame.scrollIntoView({ block: "start", behavior: reduce ? "auto" : "smooth" });
      }
    }
  });
})();
