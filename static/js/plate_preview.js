/* Read-only projection of a saved layout. The drawing never writes to the plate editor. */
(function (root) {
  const esc = value => root.LabBridge.esc(value);
  const rowNames = "ABCDEFGH";
  const M = [1.05,-.325,.875,.44,97,135];
  const project = (x,y) => [M[0]*x+M[2]*y+M[4], M[1]*x+M[3]*y+M[5]];
  const centers = Array.from({length:96}, (_,i) => {
    const col = i%12, row = Math.floor(i/12);
    const [x,y] = project(29+col*29,29+row*29);
    return {pos:rowNames[row]+(col+1), x, y};
  });
  const ramp = (id,stops,vertical=false) => `<linearGradient id="${id}" ${vertical ? 'x2="0" y2="1"' : ""}>${stops.map(([p,c]) =>
    `<stop offset="${p}%" stop-color="${c}"/>`).join("")}</linearGradient>`;
  const reference = (name,x=0,y=0) => `<use href="#lb-${name}" x="${x}" y="${y}"/>`;
  const plane = (dy=0) => `matrix(${M.slice(0,5).join(" ")} ${M[5]+dy})`;
  function drawing(wells) {
    const active = new Map(wells.map(w=>[w.position,w.gene]));
    const guides = Array.from({length:22},(_,i) => {
      const x=i*29-116;
      return `M${x},-152v600M-134,${x}h660`;
    }).join("");
    const numbers = Array.from({length:12},(_,i)=>`<text x="${29+i*29}" y="11">${i+1}</text>`).join("");
    const letters = Array.from(rowNames,(r,i)=>`<text x="9" y="${32+i*29}">${r}</text>`).join("");
    const tubes = centers.map(({x,y})=>reference("tube",x,y)).join("");
    const holes = centers.map(({pos,x,y})=>`<g transform="translate(${x} ${y})" data-well="${pos}" class="map-well${active.has(pos)?" placed":""}">
      <title>${pos}${active.has(pos) ? " · "+esc(active.get(pos)||"已排布") : ""}</title>${reference("well")}
      ${active.has(pos) ? '<g class="well-fill"><ellipse rx="14.95" ry="6.28" cy=".87" fill="url(#lb-liquid)" stroke="#a42e4659" stroke-width=".42"/><ellipse rx="13.8" ry="5.6" cy=".9" stroke="#ffe6ed66" stroke-width=".5"/><path d="M-12 1.2Q-10 6 3 5.8" stroke="#ffdfe8" stroke-width="1.2" stroke-linecap="round"/><ellipse cx="7" cy="-2.3" rx="3.4" ry=".62" fill="white" opacity=".56"/></g>' : ""}
    </g>`).join("");
    return `<svg viewBox="0 0 760 316" class="layout-model" aria-hidden="true" fill="none">
      <defs>
        ${ramp("lb-glass",[[0,"#fff"],[8,"#e1e2e6"],[27,"#c9cbd0"],[53,"#f8f9f9"],[90,"#d3d4d9"],[100,"#f9fafa"]])}
        ${ramp("lb-wall",[[0,"#d6d7da"],[7,"#a6aab2"],[31,"#eeeff2"],[57,"#bbbcc2"],[62,"#eef0f2"],[100,"#acafb6"]])}
        ${ramp("lb-cavity",[[0,"#6b6d78"],[29,"#a3a6ae"],[71,"#dbdde2"],[100,"#fdfdff"]],true)}
        ${ramp("lb-liquid",[[0,"#862840"],[35,"#c23452"],[72,"#ed6b82"],[100,"#ffbcc6"]],true)}
        <radialGradient id="lb-grid-fade"><stop offset=".43" stop-color="white"/><stop offset="1" stop-color="white" stop-opacity="0"/></radialGradient>
        <mask id="lb-plane"><rect width="760" height="316" fill="url(#lb-grid-fade)"/></mask>
        <filter id="lb-shadow" x="-30%" y="-40%" width="170%" height="200%"><feGaussianBlur stdDeviation="12"/></filter>
        <path id="lb-rim" d="M0 19 19 0H369 Q377 0 377 8 V253Q377 261 369 261H8Q0 261 0 253Z"/>
        <g id="lb-tube">
          <path d="M-15 0 -11 30Q0 51 11 30L15 0" fill="url(#lb-wall)" stroke="#afb2b9" stroke-width=".7"/>
          <path d="M-11 1 -8 28" stroke="white" stroke-width="2"/>
        </g>
        <g id="lb-well">
          <ellipse cy="1" rx="18.25" ry="8.6" fill="#989ca3" opacity=".43"/>
          <ellipse cy="-.6" rx="18.4" ry="8.5" fill="url(#lb-glass)" stroke="#fff" stroke-width=".95"/>
          <ellipse rx="15.8" ry="7.25" fill="url(#lb-cavity)" stroke="#9c9ea6" stroke-width=".55"/>
          <path d="M-15 1.8 Q-11 9 7 6.6" stroke="#fff" stroke-width="1.2" stroke-linecap="round"/><path d="M-15 -3C-13 -7 -5 -9 2 -8" stroke="#fff" stroke-width="1.35" opacity=".87"/>
        </g>
      </defs>
      <g mask="url(#lb-plane)" opacity=".8"><path transform="${plane(52)}" d="${guides}" stroke="currentColor" stroke-width=".65" opacity=".155"/>
        <path d="M0 218 748 -12M4 126 742 268M114 298 752 101" stroke="currentColor" stroke-dasharray="3 5" opacity=".2"/></g>
      <g filter="url(#lb-shadow)" opacity=".22"><use href="#lb-rim" transform="${plane(65)}" fill="var(--cast,#555861)"/></g>
      <g class="plate-body" opacity=".98">
        <use href="#lb-rim" transform="${plane(52)}" fill="url(#lb-wall)" stroke="#a7aab2" stroke-width="3"/>
        <use href="#lb-rim" transform="${plane(46)}" fill="url(#lb-glass)" stroke="white" stroke-width="3"/>
        <g opacity=".55">${tubes}</g>
        <path d="M97 143v35Q97 183 104 186L318 293Q325 296 336 293L714 176Q721 173 721 166v-35L326 251Z" fill="url(#lb-glass)" fill-opacity=".31" stroke="white"/>
        <path d="M98 146 325 260 721 138V128L325 250 98 136Z" fill="url(#lb-wall)" stroke="#f4f5f7"/>
        <path d="M325 250v44M103 179 325 290 718 168" stroke="white" stroke-width="1.65"/>
        <g transform="${plane()}">
          <use href="#lb-rim" fill="url(#lb-glass)" stroke="#fff" stroke-width="3.5"/>
          <use href="#lb-rim" stroke="#a9acb23f" stroke-width="1.1"/>
          <g fill="#686a72" text-anchor="middle" font-family="Consolas,monospace" font-size="11" font-weight="600">${numbers}${letters}</g>
        </g>
        <g class="plate-wells">${holes}</g>
      </g>
    </svg>`;
  }
  // Project a rectangular cryobox in the same space as the plate. Keep the
  // physical row / column order even for non-square boxes and dense 16×16 grids.
  function storage(box) {
    const n = box.rows, m = box.cols;
    const used = new Map(box.lots.map(lot => [lot.box_pos, lot]));
    const pitch = Math.min(560/(m+n+1), 222/(m*.346+n*.52+.6));
    const width = (m+.52)*pitch, depth = (n+.52)*pitch;
    const x0 = 380-(width+depth)*.5;
    const y0 = 132+(width*.346-depth*.52)*.5;
    const point = (x,y) => [x0+x+y,y0-.346*x+.52*y];
    const origin = (x,y) => point(x,y).join(" ");
    const matrix = (x=0,y=0) => `matrix(1 -.346 1 .52 ${origin(x,y)})`;
    const front = (x,y,dy=0) => {const [u,v]=point(x,y);return u+" "+(v+dy);};
    const corner = front(0,depth), end = front(width,depth);
    const cells = [], targets = [], labels = [];
    for(let r=0; r<n; r++) {
      const row = String.fromCharCode(65+r), y=(r+.76)*pitch;
      labels.push(`<text x="${pitch*.135}" y="${y+pitch*.1}">${row}</text>`);
      for(let c=0; c<m; c++) {
        const pos=row+(c+1), lot=used.get(pos), x=(c+.76)*pitch;
        if(!r) labels.push(`<text x="${x}" y="${pitch*.24}">${c+1}</text>`);
        cells.push(`<use href="#slot" x="${x}" y="${y}"/>`);
        // One continuous hit area for the cap and its well. The projected
        // squares share edges, so even a dense box has no gaps between targets.
        const name = pos + " · " + (lot ? lot.sample_code || lot.lot_code || "已占用" : "空位");
        const h=pitch/2;
        const area=`M${origin(x-h,y-h)}L${origin(x+h,y-h)} ${origin(x+h,y+h)} ${origin(x-h,y+h)}Z`;
        targets.push({depth:point(x,y)[1], html:`<g
          class="cryo-cell" data-slot="${pos}" aria-label="${esc(name)}" role="button" tabindex="-1" aria-pressed="false">
          <title>${esc(name)}</title>
          <path class="slot-surface" d="${area}" fill="transparent"/>
          <g transform="translate(${origin(x,y)}) scale(${pitch})">
            ${lot ? '<use class="occupied-cap" href="#tube-cap"/><ellipse class="slot-ring" cy="-.39" rx=".565" ry=".265"/>' :
              '<rect class="slot-ring" transform="matrix(1 -.346 1 .52 0 0)" x="-.45" y="-.45" width=".90" height=".90" rx=".16"/>'}
          </g>
        </g>`});
      }
    }
    return `<svg class="layout-model box-model" viewBox="75 -2 610 314" role="group" aria-label="${esc(box.name)} 占位图，方向键选择孔位">
      <defs>
        ${ramp("box-face",[[0,"#838791"],[41,"#e7e8ed"],[100,"#a1a5ae"]])}
        ${ramp("box-rim",[[0,"#fefefe"],[60,"#d9dbe0"],[100,"#fbfbfc"]])}
        ${ramp("box-well",[[0,"#686c77"],[58,"#b6b9c0"],[100,"#dcdfe5"]],true)}
        ${ramp("cap-rose",[[0,"#ac314a"],[45,"#ff94a7"],[78,"#ca3957"],[100,"#8c203c"]])}
        <g id="slot" transform="scale(${pitch})">
          <rect x="-.45" y="-.45" width=".9" height=".9" rx=".16" fill="url(#box-well)" stroke="white" stroke-width=".034"/>
          <circle r=".345" fill="#20232924" stroke="#ffffff6e" stroke-width=".025"/>
        </g>
        <g id="tube-cap">
          <ellipse rx=".527" ry=".237" fill="#58112188"/>
          <path d="M-.52 -.39V-.02A.52 .222 0 0 0 .52 -.02V-.39Z" fill="url(#cap-rose)"/>
          <path d="M-.46 -.25v.31m.09-.26v.31m.1-.28v.31m.1-.29v.31m.11-.30v.31m.11-.31v.31m.11-.32v.31m.11-.34v.31m.1-.36v.31m.09-.37v.31" stroke="#63182c66" stroke-width=".026"/>
          <ellipse cy="-.39" rx=".52" ry=".225" fill="#ec5f7b" stroke="#ffe2e7" stroke-width=".045"/>
          <ellipse cy="-.39" rx=".4" ry=".16" fill="#cf3757" stroke="#ffbccc" stroke-width=".024"/>
        </g>
      </defs>
      <g class="box-plastic">
        <rect width="${width}" height="${depth}" rx="7" transform="translate(0 54) ${matrix()}" style="filter:blur(10px)" fill="var(--cast,#4a4a50)" opacity=".27"/>
        <path d="M${origin(0,0)}L${corner} ${end} ${front(width,depth,48)} ${front(0,depth,48)} ${front(0,0,48)}Z" fill="url(#box-face)" stroke="white" stroke-width="1.5"/>
        <path d="M${corner}v48L${front(width,depth,48)}V${point(width,depth)[1]}Z" fill="#53566340" stroke="white"/>
        <path d="M${front(0,0,40)}L${front(0,depth,40)} ${front(width,depth,40)}" fill="none" stroke="white" stroke-width="1.6"/>
        <g transform="${matrix()}">
          <rect width="${width}" height="${depth}" rx="6" fill="url(#box-rim)" stroke="white" stroke-width="3"/>
          ${cells.join("")}
          <g font-size="${pitch*.28}" font-family="Consolas,monospace" text-anchor="middle" fill="#494c57">${labels.join("")}</g>
        </g>
      </g>
      ${targets.sort((a,b)=>a.depth-b.depth).map(cell=>cell.html).join("")}</svg>`;
  }
  root.LabPlatePreview = {drawing, storage};
})(globalThis);
