/* 离线线性图标。统一 24 视口，描边用 currentColor。 */
(function (root) {
  var paths = {
    paw: '<ellipse cx="4" cy="10" rx="1.65" ry="2.3"/><ellipse cx="20" cy="10" rx="1.65" ry="2.3"/><ellipse cx="9" cy="5" rx="1.6" ry="2.4"/><ellipse cx="15" cy="5" rx="1.6" ry="2.4"/><path d="M6 16q6-11 12 0c2 5-2 6-6 4-4 2-8 1-6-4z"/>',
    cell: '<path d="M21 12c0 5-3 9-8 9S3 18 3 13q0-6 5-9c5-3 13 1 13 8Z"/><circle cx="10" cy="11" r="3"/><path d="M16 14v.4M12 17v.4M16 8v.4"/>',
    users: '<circle cx="9" cy="8" r="3.5"/><path d="M2 20v-1a6 5 0 0 1 6-5h2a6 5 0 0 1 6 5v1M16 5a3 3 0 1 1 0 6m1 3q5 0 5 6"/>',
    home: '<path d="M4 10.5 12 4l8 6.5V20a1 1 0 0 1-1 1h-5v-6H10v6H5a1 1 0 0 1-1-1z"/>',
    flask: '<path d="M10 3h4M10 3v5L5.5 19A2 2 0 0 0 7.4 22h9.2a2 2 0 0 0 1.9-3L14 8V3M8 14h8"/>',
    box: '<path d="M3 8l9-4 9 4-9 4-9-4z"/><path d="M3 8v8l9 4 9-4V8"/><path d="M12 12v8"/>',
    book: '<path d="M5 4.5A2.5 2.5 0 0 1 7.5 2H20v18H7.5A2.5 2.5 0 0 0 5 22.5z"/><path d="M5 4.5V22"/>',
    folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    search: '<circle cx="11" cy="11" r="6"/><path d="m16 16 4 4"/>',
    sliders: '<path d="M4 7h16M4 12h16M4 17h16"/><circle cx="8" cy="7" r="2"/><circle cx="15" cy="12" r="2"/><circle cx="10" cy="17" r="2"/>',
    upload: '<path d="M12 16V5M8 8l4-4 4 4"/><path d="M5 19h14"/>',
    download: '<path d="M12 5v11M8 12l4 4 4-4"/><path d="M5 19h14"/>',
    copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M4 16V6a2 2 0 0 1 2-2h10"/>',
    trash: '<path d="M4 7h16M9 7V5h6v2M7 7l1 13h8l1-13"/>',
    rotate: '<path d="M20 12a8 8 0 1 1-2.3-5.7L20 8"/><path d="M20 3v5h-5"/>',
    alert: '<path d="M12 4 3 19h18L12 4z"/><path d="M12 10v4M12 17h.01"/>',
    check: '<path d="m5 12 5 5L20 7"/>',
    x: '<path d="M6 6l12 12M18 6 6 18"/>',
    "chevron-right": '<path d="m9 6 6 6-6 6"/>',
    grid: '<rect x="4" y="4" width="6" height="6" rx="1"/><rect x="14" y="4" width="6" height="6" rx="1"/><rect x="4" y="14" width="6" height="6" rx="1"/><rect x="14" y="14" width="6" height="6" rx="1"/>',
    chart: '<path d="M4 19V5M4 19h16"/><path d="M8 15v-3M12 15V8M16 15v-5"/>',
    layers: '<path d="m12 3 9 5-9 5-9-5 9-5z"/><path d="m3 12 9 5 9-5M3 16l9 5 9-5"/>',
    activity: '<path d="M3 12h4l2-6 4 12 2-6h6"/>',
    microscope: '<path d="M6 18h12M8 18v-3h6l2-6H9"/><circle cx="9" cy="7" r="2"/><path d="M14 9h3M9 9v3"/>'
  };

  function icon(name, size) {
    var body = paths[name] || paths.grid;
    var px = Number(size) || 16;
    return '<svg class="icon" width="' + px + '" height="' + px + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + body + "</svg>";
  }

  root.LabIcons = { icon: icon };
})(typeof globalThis !== "undefined" ? globalThis : this);
