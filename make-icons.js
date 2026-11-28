// Draws the app icon (a dwarf with a red cap on navy) as PNGs, no dependencies.
const zlib=require('zlib'),fs=require('fs');
function png(w,h,px){const raw=Buffer.alloc((w*4+1)*h);for(let y=0;y<h;y++){raw[y*(w*4+1)]=0;px.copy(raw,y*(w*4+1)+1,y*w*4,(y+1)*w*4)}
  const chunk=(t,d)=>{const l=Buffer.alloc(4);l.writeUInt32BE(d.length);const td=Buffer.concat([Buffer.from(t),d]);const c=Buffer.alloc(4);c.writeUInt32BE(zlib.crc32(td)>>>0);return Buffer.concat([l,td,c])};
  const ih=Buffer.alloc(13);ih.writeUInt32BE(w,0);ih.writeUInt32BE(h,4);ih[8]=8;ih[9]=6;
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',ih),chunk('IDAT',zlib.deflateSync(raw)),chunk('IEND',Buffer.alloc(0))])}
function tri(x,y,a,b,c){const s=(p,q,r)=>(p[0]-r[0])*(q[1]-r[1])-(q[0]-r[0])*(p[1]-r[1]);const d1=s([x,y],a,b),d2=s([x,y],b,c),d3=s([x,y],c,a);return !((d1<0||d2<0||d3<0)&&(d1>0||d2>0||d3>0))}
function color(u,v){ // u,v in the 60x80 dwarf box
  if(tri(u,v,[30,2],[46,35],[14,35]))return [214,40,57];
  if(Math.hypot(u-30,v-45)<=11)return [244,201,93];
  if(v<=80&&((u-30)/18)**2+((v-80)/26)**2<=1)return [244,201,93];
  return null}
for(const size of [180,512]){const px=Buffer.alloc(size*size*4),s=size*0.62/80,ox=(size-60*s)/2,oy=(size-80*s)/2;
  for(let y=0;y<size;y++)for(let x=0;x<size;x++){let r=0,g=0,b=0;for(const dx of [.25,.75])for(const dy of [.25,.75]){const c=color((x+dx-ox)/s,(y+dy-oy)/s)||[20,33,61];r+=c[0];g+=c[1];b+=c[2]}
    const o=(y*size+x)*4;px[o]=r/4;px[o+1]=g/4;px[o+2]=b/4;px[o+3]=255}
  fs.writeFileSync(`icon-${size}.png`,png(size,size,px))}
