import { useEffect, useId, useState } from 'react';
import type { Album } from '../api';

const palette=[
  ['#1d1f38','#8c839d','#ddb7a9'],['#221b17','#9a5b38','#f7ac72'],['#101e2d','#4b84a2','#b7e1e3'],['#1b161e','#d87691','#f4b16e'],
  ['#0a272b','#247e77','#c6f1a8'],['#241936','#955479','#efb2b5'],['#171725','#59608a','#b4adcf'],['#141e26','#618b96','#d0e0d8'],
];
export function seedFromId(id: string) {
  let hash = 0;
  for (let i = 0; i < id.length; i++) hash = (hash * 31 + id.charCodeAt(i)) >>> 0;
  return hash % 8;
}

export function Art({ n, hero = false }: { n: number; hero?: boolean }) {
  const id=useId().replace(/:/g, '');
  const [dark,mid,light]=palette[n%8];
  const ref=(s:string)=>`url(#${id}${s})`;
  const w=hero?1000:400, h=hero?290:400;
  const rnd=(i:number)=>{const x=Math.sin(i*127.1+311.7)*43758.5453;return x-Math.floor(x);};
  return <svg aria-hidden="true" className="block h-full w-full" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="xMidYMid slice">
    <defs>
      <linearGradient id={id+'bg'} x2=".86" y2="1" gradientUnits="objectBoundingBox"><stop stopColor={dark}/><stop offset=".63" stopColor={mid}/><stop offset="1" stopColor={light}/></linearGradient>
      <radialGradient id={id+'glow'}><stop stopColor={light} stopOpacity=".9"/><stop offset="1" stopColor={mid} stopOpacity="0"/></radialGradient>
      <radialGradient id={id+'orb'} cx=".25" cy=".75" r=".85"><stop stopColor={mid}/><stop offset=".65" stopColor={dark}/><stop offset="1" stopColor="#10101b"/></radialGradient>
      <linearGradient id={id+'land'} x2=".3" y2="1"><stop stopColor={mid}/><stop offset="1" stopColor={dark}/></linearGradient>
      <filter id={id+'noise'} x="0%" y="0%" width="100%" height="100%"><feTurbulence type="fractalNoise" baseFrequency=".72" numOctaves="3" stitchTiles="stitch"/></filter>
    </defs>
    <rect width={w} height={h} fill={ref('bg')}/>
    {n===0 ? <>
      <ellipse cx={hero?745:205} cy={hero?184:230} rx={hero?445:245} ry={hero?235:240} fill={ref('glow')}/>
      {Array.from({length:65},(_,i)=><circle key={i} cx={rnd(i)*w} cy={rnd(i+100)*h*.78} r={.35+rnd(i+230)*.9} fill="#fff4eb" opacity={.13+rnd(i+70)*.4}/>)}
      <circle cx={hero?735:207} cy={hero?131:175} r={hero?102:105} fill={ref('orb')} stroke={light} strokeOpacity=".55"/>
      {Array.from({length:7},(_,i)=>{const y=h*.67+i*h*.048;return <path key={i} d={`M0 ${y+24} Q${w*.15} ${y-37} ${w*.33} ${y+8} T${w*.65} ${y+9} T${w} ${y-12} V${h}H0Z`} fill={i%2?dark:ref('land')} opacity={.38+i*.062}/>;})}
      {Array.from({length:13},(_,i)=><path key={i} d={`M0 ${h*.77+i*5} Q${w*.25} ${h*.70+i*7} ${w*.5} ${h*.80+i*5} T${w} ${h*.8+i*5}`} fill="none" stroke={light} strokeOpacity=".14"/>)}
    </> : n===1 ? <>
      <circle cx="266" cy="115" r="75" fill={light} opacity=".92"/><circle cx="266" cy="115" r="98" fill="none" stroke={light} opacity=".43"/>
      {Array.from({length:12},(_,i)=><path key={i} d={`M0 ${180+i*15} Q${70+i*3} ${105+i*20} ${145+i*11} ${204+i*10} T400 ${163+i*14} V400H0Z`} fill={i%2?dark:ref('land')} stroke={light} strokeOpacity=".37" opacity={.48+i*.035}/>)}
    </> : n===2 ? <>
      <rect width="400" height="400" fill={dark}/><ellipse cx="205" cy="200" rx="210" ry="180" fill={ref('glow')} opacity=".58"/>
      {Array.from({length:39},(_,i)=><ellipse key={i} cx="199" cy="202" rx={25+i*4.4} ry={12+i*3.2} transform={`rotate(${-34+i*1.18} 199 202)`} fill="none" stroke={i%5===0?'#e3f1ef':light} strokeOpacity={.25+i*.012} strokeWidth={i%5===0?1.6:.75}/>)}
      <circle cx="199" cy="202" r="6" fill={light}/>
    </> : n===3 ? <>
      <rect width="400" height="400" fill="#24212a"/>
      {['#d66d86','#e98c76','#edb771','#dcd37e','#a8b989','#577d81','#52638f','#795a87'].map((c,i)=><path key={c} d={`M${200+i*30} -30h41L${63+i*29} 430H${21+i*29}Z`} fill={c}/>)}
      <circle cx="203" cy="198" r="117" fill="#16151c" fillOpacity=".75" stroke="#f7caa5" strokeOpacity=".74"/>
      <circle cx="203" cy="198" r="92" fill="none" stroke="#f7caa5" strokeOpacity=".55"/><path d="M203 112v172m-86-86h172m-146-60 120 120m0-120L143 258" stroke="#f7caa5" opacity=".64"/><circle cx="203" cy="198" r="31" fill="#e9ab91"/>
    </> : <>
      <rect width="400" height="400" fill={dark}/><ellipse cx="204" cy="207" rx="230" ry="230" fill={ref('glow')}/>
      {Array.from({length:45},(_,i)=><path key={i} d={n%2===0?`M${27+i*8} 0 Q${360-i*3} 130 ${92+i*5} 225 T${49+i*8} 400`:`M0 ${45+i*7} Q141 ${15+i*10} 205 ${191+i*2} T400 ${91+i*7}`} fill="none" stroke={light} strokeOpacity={.19+i*.012} strokeWidth={i%5===0?2:1}/>)}
      <circle cx={n%2===0?223:193} cy={n%2===0?170:204} r={n===5?58:37} fill={ref('orb')} stroke={light} strokeOpacity=".7"/>
    </>}
    <rect width={w} height={h} filter={ref('noise')} opacity=".21" style={{mixBlendMode:'soft-light'}}/>
  </svg>;
}

/** Real cover from the file tags; generated artwork only as a fallback. */
export function AlbumArt({ album, hero = false }: { album: Album; hero?: boolean }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [album.coverUrl]);
  if (album.coverUrl && !failed) {
    return (
      <img
        src={album.coverUrl}
        alt=""
        className="block h-full w-full object-cover"
        onError={() => setFailed(true)}
      />
    );
  }
  return <Art n={seedFromId(album.id)} hero={hero} />;
}
