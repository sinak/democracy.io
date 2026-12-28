// A restored tab can keep an expired link after a redirect. Match the page
// the server rendered before React Router chooses a route to hydrate.
export const HYDRATION_URL_SCRIPT = `(function(){
  function decode(path){
    try{return decodeURIComponent(path)}catch(e){return path}
  }
  try{
    var script=document.currentScript,location=window.location;
    var url=script.getAttribute("data-url"),origin=script.getAttribute("data-origin");
    script.removeAttribute("data-url");
    script.removeAttribute("data-origin");
    if(!url||!origin||origin!==location.origin)return;
    if(decode(url.split("?")[0])!==decode(location.pathname)){
      var state=window.history.state,next=null;
      if(state&&typeof state==="object"&&typeof state.idx==="number"){
        next={idx:state.idx,key:Math.random().toString(36)};
      }
      window.history.replaceState(next,"",url);
    }
  }catch(e){}
})();`;
