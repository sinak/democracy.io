import type { AppEnv } from "./config.server";

export function measurementId(request: Request, env: Pick<AppEnv, "SITE_URL" | "GA_MEASUREMENT_ID" | "GA_DEV">) {
  const id = env.GA_MEASUREMENT_ID;
  if (!id || !/^G-[A-Z0-9]+$/.test(id) || !env.SITE_URL || !URL.canParse(env.SITE_URL)) return null;
  const url = new URL(request.url);
  if (url.origin !== new URL(env.SITE_URL).origin || url.searchParams.getAll("embed").includes("1")) return null;
  // Wrangler dev inherits production vars, and .dev.vars can point SITE_URL at the dev server.
  const local = /^(?:127\.0\.0\.1|\[::1\]|(?:.*\.)?localhost)\.?$/.test(url.hostname);
  return local && env.GA_DEV !== "1" ? null : id;
}

// Runs only in /visits-frame. Give automatic events the same clean page as our
// explicit ones. Values in config would override later changes made with set.
// A document that fits in one screen would trigger an automatic scroll event.
export function visitsScript(id: string) {
  return String.raw`(function(){
  if(window.parent===window||location.search||location.hash)return;
  var id="${id}",configured=false,origin=location.origin;
  document.body.style.height="10000px";
  document.body.id="visits-frame";
  window.dataLayer=[];
  window.gtag=function(){window.dataLayer.push(arguments)};
  gtag("consent","default",{ad_storage:"denied",ad_user_data:"denied",ad_personalization:"denied",analytics_storage:"granted"});
  gtag("js",new Date());

  function string(v,max){return typeof v==="string"&&v.length<=max}
  window.addEventListener("message",function(e){
    if(e.source!==window.parent||e.origin!==origin||window.parent===window)return;
    var d=e.data;
    if(!d||d.type!=="democracy-io:visit")return;
    if(d.event!=="page_view"&&!(configured&&d.event==="user_engagement"))return;
    if(!string(d.page_location,2048)||d.page_location.indexOf(origin+"/")!==0||
       /^\/visits-frame(?:[/?#]|$)/i.test(d.page_location.slice(origin.length))||
       !string(d.page_referrer,1024)||!string(d.page_title,200))return;
    var ms=d.engagement_time_msec;
    if(typeof ms!=="number"||!isFinite(ms)||ms<0)return;
    var page={page_location:d.page_location,page_referrer:d.page_referrer,page_title:d.page_title};
    if(d.event==="page_view"){
      gtag("set",page);
      if(!configured){
        gtag("config",id,{send_page_view:false,allow_google_signals:false,allow_ad_personalization_signals:false});
        configured=true;
      }
    }
    gtag("event",d.event,{page_location:page.page_location,page_referrer:page.page_referrer,
      page_title:page.page_title,engagement_time_msec:Math.min(ms,86400000)});
  });

  function tell(type){window.parent.postMessage({type:type},origin)}
  var tag=document.createElement("script");
  tag.onload=function(){tell("democracy-io:visits-ready")};
  tag.onerror=function(){tell("democracy-io:visits-blocked")};
  tag.src="https://www.googletagmanager.com/gtag/js?id="+id;
  document.head.appendChild(tag);
})();`;
}
