import {Mesh, MeshGeometry, Shader, UniformGroup, type Texture} from 'pixi.js'

// Offscreen targets have their origin at texture coordinate (0,0).
export function quad(fragment:string, textures:Record<string,Texture>,screen=false){
  const data=new UniformGroup({
    uCam:{type:'vec4<f32>',value:new Float32Array(4)},
    uShake:{type:'vec4<f32>',value:new Float32Array(4)},
    uEvent:{type:'vec4<f32>',value:new Float32Array(4)},
    uFx:{type:'vec4<f32>',value:new Float32Array(4)}
  })
  const shader=Shader.from({gl:{
    vertex:`in vec2 aPosition;
    out vec2 uv;
    void main(){
      uv=aPosition;
      gl_Position=vec4((uv*2.-1.)*vec2(1.,${screen?'-1.':'1.'}),0.,1.);
    }`,
    fragment:`precision highp float;
    in vec2 uv;
    out vec4 finalColor;
    uniform vec4 uCam,uShake,uEvent,uFx;
    const vec2 size=vec2(1920.,1080.);
    ${fragment}`
  },resources:{data,...Object.fromEntries(Object.entries(textures).map(([k,v])=>[k,v.source]))}})
  const geometry=new MeshGeometry({})
  const mesh=new Mesh({geometry,shader})
  return {mesh,...data.uniforms,dispose(){shader.destroy();geometry.destroy()}}
}

export const plate=`
uniform sampler2D uClean,uBroken,uDepth,uNeon;
void main(){
  if(uShake.w>0.){
    float light=clamp(.9-length(uv-vec2(1290.,495.)/size)*1.6,.05,1.);
    finalColor=vec4(light*mix(vec3(1.,.65,.35),vec3(.35,.7,1.),uFx.x),1.);
    return;
  }
  float c=cos(uCam.w),s=sin(uCam.w);
  vec2 v=mat2(c,-s,s,c)*((uv-.5)*size-uShake.xy)*(1456./1920.);
  vec2 world,st;
  float p=1.;
  for(int i=0;i<2;i++){
    float z=1.2*pow(uCam.z/1.2,.6+.4*p);
    world=mix(vec2(700.,470.),uCam.xy,p)+v/z;
    st=world/vec2(1456.,819.);
    p=.35+.65*texture(uDepth,st).r;
  }
  st=1.-abs(1.-abs(st));
  vec3 rgb=uShake.z>0.?texture(uBroken,st).rgb:texture(uClean,st).rgb;
  float flick=world.x<728.?uEvent.x:uEvent.y;
  vec2 d=abs(world-vec2(1085.,444.))-vec2(49.,34.);
  float signMask=1.-smoothstep(-6.,6.,max(d.x,d.y));
  float dim=1.-texture(uNeon,st).r*(1.-flick)-signMask*uEvent.z;
  finalColor=vec4(rgb*.9*clamp(dim,.15,1.),1.);
}`

export const highlights=`
uniform sampler2D uScene;
void main(){
  finalColor=vec4(max(texture(uScene,uv).rgb-.72,0.),1.);
}`

export const post=`
uniform sampler2D uScene,uBright;
vec3 glow(vec2 pt,vec2 r){
  return .25*(texture(uBright,pt+r).rgb+texture(uBright,pt-r).rgb+
    texture(uBright,pt+vec2(r.x,-r.y)).rgb+texture(uBright,pt+vec2(-r.x,r.y)).rgb);
}
void main(){
  vec2 pt=uv;
  vec2 delta=pt*size-uFx.xy;
  float wf=uFx.z;
  float ring=0.;
  if(wf>=0. && wf<24.){
    float r=length(delta)+.001;
    float q=(r-60.-wf*46.)/69.;
    float amp=34.*(1.-wf/24.);
    float wave=exp(-q*q);
    pt-=delta/r*amp*wave/size;
    ring=.18*wave*min(amp/30.,1.);
  }
  vec3 rgb=texture(uScene,pt).rgb;
  if(uFx.w>0.){
    for(int i=1;i<6;i++){
      rgb+=texture(uScene,(uFx.xy+delta/(1.+uFx.w*float(i)/5.))/size).rgb;
    }
    rgb/=6.;
  }
  float ca=uEvent.x;
  if(ca>0.){
    rgb.r=texture(uScene,.5+(pt-.5)/(1.+ca)).r;
    rgb.b=texture(uScene,.5+(pt-.5)/(1.-ca)).b;
  }
  rgb+=ring+.9*glow(pt,vec2(11.)/size)+.6*glow(pt,vec2(34.)/size);
  float v=clamp((max(rgb.r,max(rgb.g,rgb.b))-.22)/.16,0.,1.);
  if(uEvent.y==1.) rgb=.15*rgb+.85;
  if(uEvent.y==2.) rgb=vec3(1.-v);
  if(uEvent.y==3.) rgb=v*vec3(1.,.12,.1);
  vec2 xy=2.*uv-1.;
  float grain=fract(52.982*(fract(dot(gl_FragCoord.xy+uEvent.z,vec2(.06711,.00583)))))-.5;
  finalColor=vec4(rgb*(1.-.228*dot(xy,xy))+.0415*grain,1.);
}`


