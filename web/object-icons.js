// Closed, monochrome vector library. No external assets or user-supplied SVG.
(()=>{
  'use strict';
  const paths={
    folder:'M3 7V5h7l2 2h9v13H3z',
    briefcase:'M3 7h18v13H3z M8 7V4h8v3 M3 12h18 M10 12v2h4v-2',
    check:'M5 12l4 4L19 6',
    clock:'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M12 7v5l3 2',
    flag:'M5 21V4m0 1c5-4 9 4 14 0v10c-5 4-9-4-14 0',
    bolt:'M13 2 4 14h7l-1 8 10-13h-7z',
    bug:'M8 8l-3-3m11 3 3-3M5 11H2m3 5-3 2m17-7h3m-3 5 3 2 M6 13a6 6 0 0 1 12 0v3a6 6 0 0 1-12 0z M9 7V6a3 3 0 0 1 6 0v1 M12 12v10',
    code:'M8 6 2 12l6 6m8-12 6 6-6 6 M14 3l-4 18',
    tool:'M14 6a5 5 0 0 0-7 6L2.5 17l4 4 5-5a5 5 0 0 0 6-7l-4 4-3-3z',
    chart:'M4 3v17h17 M8 16v-4m5 4V8m5 8V5',
    person:'M12 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8z M4 21v-2a5 5 0 0 1 5-5h6a5 5 0 0 1 5 5v2',
    group:'M9 4a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7z M2 21v-2a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v2 M17 4a3.5 3.5 0 0 1 0 7m1 3a5 5 0 0 1 4 5v2',
    star:'m12 2 3 6.5 7 1-5 5 1.4 7-6.4-3.5-6.4 3.5L7 14.5l-5-5 7-1z',
    book:'M3 4h7a3 3 0 0 1 2 2 3 3 0 0 1 2-2h7v16h-7a3 3 0 0 0-2 2 3 3 0 0 0-2-2H3z M12 6v16',
    calendar:'M4 5h16v16H4z M4 10h16 M8 3v4m8-4v4 M8 14h2m4 0h2m-8 3h2',
    clipboard:'M8 5H5v16h14V5h-3 M9 3h6v5H9z M8 12h8m-8 4h8',
    target:'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10z M12 12h.01',
    settings:'M10 3h4l.6 3 2 .9 2.7-1.6 2 3.5-2.4 2v2.4l2.4 2-2 3.5-2.7-1.6-2 .9-.6 3h-4l-.6-3-2-.9-2.7 1.6-2-3.5 2.4-2v-2.4l-2.4-2 2-3.5 2.7 1.6 2-.9z M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
    mail:'M3 5h18v14H3z M3 6l9 7 9-7',
    globe:'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M3 12h18 M12 3c-5 4-5 14 0 18m0-18c5 4 5 14 0 18',
    home:'M2 11 12 3l10 8 M5 9v12h5v-6h4v6h5V9',
    shield:'M12 3 4 6v7c0 4 5 7 8 9 3-2 8-5 8-9V6z M8 12l3 3 5-5',
    lock:'M5 10h14v11H5z M8 10V7a4 4 0 0 1 8 0v3 M12 14v3',
    heart:'M12 21 4 13a5.5 5.5 0 0 1 8-7 5.5 5.5 0 0 1 8 7z',
    bookmark:'M6 3h12v18l-6-4-6 4z',
    search:'M10 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14z M15 15l6 6',
    lightbulb:'M9 19h6m-5 3h4 M9 16c0-3-4-4-4-8a7 7 0 0 1 14 0c0 4-4 5-4 8z',
    rocket:'M11 14 9 12c2-6 6-9 12-9 0 6-3 10-9 12z M9 12H5l-3 5 7-1m3-1v4l5-3v-3 M8 18l-4 4m12-15h.01',
    tag:'M3 3h9l9 9-9 9-9-9z M8 8h.01',
    warning:'M12 3 2 20h20z M12 9v5m0 3h.01',
    question:'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M9 9a3 3 0 1 1 4 3c-1 .4-1 1-1 2m0 3h.01',
    info:'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M12 11v6m0-10h.01',
    "plc":"M4 3h16v18H4z M7 6h10v5H7z M7 15h2m3 0h2m3 0h.01 M7 18h2m3 0h2m3 0h.01",
    "sensor":"M9 4h6v9H9z M12 13v8 M5 6a9 9 0 0 0 0 8m14-8a9 9 0 0 1 0 8",
    "gauge":"M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M6 12h1m11 0h-1M12 6v1m0 5 4-3 M9 17h6",
    "calibration":"M4 6h16M4 12h16M4 18h16 M8 4v4m8 2v4m-5 2v4",
    "cabinet":"M4 3h16v18H4z M7 6h10v5H7z M7 15h6m3-1v3 M7 18h6",
    "electrical":"M12 2v3m-4-1 1 3m7-3-1 3 M8 8h8l-6 7h5l-6 7",
    "circuit":"M3 12h4l2-4 4 8 2-4h6 M6 12a2 2 0 1 0-4 0m18 0a2 2 0 1 0 2-2",
    "relay":"M3 6h4l7 5m1 1h6 M3 18h4m10 0h4 M7 14h10v8H7z M12 11v3",
    "motor":"M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16z M8 15V9l4 4 4-4v6 M2 11h2m16 0h2",
    "pump":"M12 5a7 7 0 1 0 0 14 7 7 0 0 0 0-14z M12 9l4 3-4 3z M19 12h3V3h-8v2 M5 12H2v7",
    "valve":"M3 7l9 5-9 5z M21 7l-9 5 9 5z M12 12V5m-4 0h8",
    "factory":"M3 21V9l6 4V9l6 4V5h4l2 16z M6 17h2m4 0h2m4 0h1",
    "conveyor":"M4 11h16a3 3 0 0 1 0 6H4a3 3 0 0 1 0-6z M5 14h.01m5 0h.01m5 0h.01m5 0h.01 M6 17v4m12-4v4 M5 5h5v6H5z M13 3h5v8h-5",
    "robot-arm":"M4 21h11 M7 21v-5l3-5 4-6 M14 5l5 3-3 4m0 0 3 2m-3-2-3 3 M10 11l4 4v6 M7 16h7",
    "hard-hat":"M3 16h18v3H3z M5 16v-3a7 7 0 0 1 14 0v3 M10 5v5m4-5v5",
    "blueprint":"M3 3h15v15H3z M18 18h3v3H6 M6 6h9v9H6z M6 11h5V6",
    "compass":"M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M16 8l-3 5-5 3 3-5z",
    "ruler":"M4 15 15 4l5 5L9 20z M9 12l2 2m1-5 2 2m1-5 2 2m-11 7 2 2",
    "caliper":"M4 3v16h4V3 M8 9h13v4H8 m7 0v5h6 M12 9v2m3-2v2m3-2v2",
    "level":"M3 8h18v8H3z M9 8v8m6-8v8 M12 10a2 2 0 1 0 0 4 2 2 0 0 0 0-4z",
    "tripod":"M8 3h8v5H8z M12 8v6 M12 11 5 22m7-11 7 11m-7-8v8",
    "survey":"M7 4h9v6H7z M16 6h4v2h-4 M11 10v4 M11 13 4 22m7-9 7 9m-7-9v9 M5 3v8",
    "contour":"M3 17c3-5 3-10 9-10s6 5 9 10 M5 20c2-4 4-8 7-8s5 4 7 8 M8 22c1-3 3-5 4-5s3 2 4 5 M3 10c2-5 5-8 9-8s7 3 9 8",
    "quarry":"M2 5h20 M2 9h4l2 4h8l2-4h4 M2 14h4l2 4h8l2-4h4 M2 20h20",
    "mountain":"M2 20 9 5l5 8 3-5 5 12z M6 12l3-2 3 2",
    "drill":"M4 4h13v6H4z M7 10v5H4v-5 M17 7h5 M14 10v5l-3 3v4 M4 7h5",
    "cube":"M12 2 21 7v10l-9 5-9-5V7z M3 7l9 5 9-5 M12 12v10",
    "layers":"M12 3 22 8 12 13 2 8z M2 12l10 5 10-5 M2 16l10 5 10-5",
    "grid":"M3 3h18v18H3z M9 3v18m6-18v18M3 9h18M3 15h18",
    "polyline":"M4 19l5-12 6 8 5-11 M2 17h4v4H2z M7 5h4v4H7z M13 13h4v4h-4z M18 2h4v4h-4z",
    "arc":"M3 18a9 9 0 0 1 18 0 M2 17h3v3H2z M19 17h3v3h-3z M10 8h4v3h-4z",
    "coordinates":"M4 3v17h17 M4 20 15 9 M12 9h3v3 M4 3 2 6m2-3 2 3 M21 20l-3-2m3 2-3 2",
    "terminal":"M3 4h18v16H3z M7 8l4 4-4 4m7 0h4",
    "database":"M4 6a8 3 0 1 0 16 0 8 3 0 1 0-16 0z M4 6v6c0 4 16 4 16 0V6 M4 12v6c0 4 16 4 16 0v-6",
    "server":"M3 3h18v7H3z M3 14h18v7H3z M6 6h.01m3 0h.01m6 0h3 M6 17h.01m3 0h.01m6 0h3",
    "cloud":"M7 19a5 5 0 1 1 1-10 6 6 0 0 1 11 2 4 4 0 1 1 0 8z",
    "download":"M12 3v12m-5-5 5 5 5-5 M3 16v5h18v-5",
    "upload":"M12 16V3m-5 5 5-5 5 5 M3 16v5h18v-5",
    "git-branch":"M6 7a2 2 0 1 0 0-4 2 2 0 0 0 0 4z M6 17a2 2 0 1 0 0 4 2 2 0 0 0 0-4z M18 7a2 2 0 1 0 0-4 2 2 0 0 0 0 4z M6 7v10m12-10v2c0 4-12 2-12 6",
    "package":"M12 3 21 7v10l-9 5-9-5V7z M3 7l9 5 9-5 M12 12v10 M7 5l10 5",
    "shield-check":"M12 3 4 6v7c0 4 5 7 8 9 3-2 8-5 8-9V6z M7 12l3.5 3.5L17 9",
    "translate":"M2 5h12 M8 2v3m4 0c-1 6-4 8-10 11m2-8c1 3 4 6 8 8 M14 21l4-10 4 10m-7-3h6",
    "language":"M3 19l5-14 5 14m-8-4h6 M15 5h6m-3-2v2 M21 5c-1 6-4 9-7 11m1-7 5 5",
    "monitor":"M3 4h18v13H3z M12 17v4 M8 21h8",
    "smartphone":"M7 2h10v20H7z M7 5h10m-10 14h10 M12 20h.01",
    "browser":"M3 4h18v16H3z M3 9h18m-15-2h.01m3 0h.01m3 0h.01",
    "film":"M3 3h18v18H3z M7 3v18m10-18v18 M3 8h4m10 0h4 M3 16h4m10 0h4 M7 12h10",
    "clapperboard":"M3 10h18v11H3z M3 10l-1-4 17-4 1 4z M7 5l3 3m3-4 3 3 M3 14h18",
    "camera":"M3 7h5l2-3h4l2 3h5v13H3z M12 10a4 4 0 1 0 0 8 4 4 0 0 0 0-8z",
    "video":"M3 6h13v13H3z M16 10l6-4v13l-6-4",
    "microphone":"M9 3a3 3 0 0 1 6 0v9a3 3 0 0 1-6 0z M5 10v2a7 7 0 0 0 14 0v-2 M12 19v3m-4 0h8",
    "headphones":"M3 14v-2a9 9 0 0 1 18 0v2 M3 14h4v7H3z M17 14h4v7h-4z",
    "music-note":"M9 17V4l11-2v12 M9 5l11-2 M9 17a3 3 0 1 1-3-3h3 M20 14a3 3 0 1 1-3-3h3",
    "speaker":"M3 9h4l5-5v16l-5-5H3z M16 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14",
    "play":"M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M10 8l6 4-6 4z",
    "subtitles":"M3 5h18v14H3z M6 12h5m3 0h4m-12 3h8m3 0h1",
    "map":"M3 5l6-2 6 2 6-2v16l-6 2-6-2-6 2z M9 3v16m6-14v16",
    "map-pin":"M12 3a6 6 0 0 0-6 6c0 5 6 12 6 12s6-7 6-12a6 6 0 0 0-6-6z M12 7a2 2 0 1 0 0 4 2 2 0 0 0 0-4z",
    "building":"M4 21V4h11v17m0-12h5v12 M2 21h20 M7 8h2m3 0h.01 M7 12h2m3 0h.01 M7 16h2m10-3h.01m0 4h.01",
    "bridge":"M2 19h20 M4 19V7m16 12V7 M4 8c5 10 11 10 16 0 M8 14v5m4-3v3m4-5v5",
    "road":"M8 3 3 21m13-18 5 18 M12 3v4m0 3v4m0 3v4",
    "tree":"M12 3 4 13h4l-4 5h16l-4-5h4z M12 18v4",
    "leaf":"M20 3C8 3 3 8 4 15c1 6 8 7 12 2 3-4 4-9 4-14z M4 20l11-11",
    "animal":"M12 11c-3 0-7 5-7 8 0 2 2 2 4 1l3-1 3 1c2 1 4 1 4-1 0-3-4-8-7-8z M5 6a2 2 0 1 0 0 4 2 2 0 0 0 0-4z M10 2a2 2 0 1 0 0 4 2 2 0 0 0 0-4z M15 2a2 2 0 1 0 0 4 2 2 0 0 0 0-4z M20 6a2 2 0 1 0 0 4 2 2 0 0 0 0-4z",
    "water":"M2 8c4-4 6 4 10 0s6 4 10 0 M2 13c4-4 6 4 10 0s6 4 10 0 M2 18c4-4 6 4 10 0s6 4 10 0",
    "landscape":"M2 20 9 10l5 5 3-4 5 9z M17 3a3 3 0 1 0 0 6 3 3 0 0 0 0-6z",
    "palette":"M12 3a9 9 0 1 0 0 18h2a2 2 0 0 0 1-4 2 2 0 0 1 1-4h3c2 0 2-2 2-3a9 9 0 0 0-9-7z M7 10h.01m3-3h.01m5 0h.01m3 3h.01",
    "image":"M3 4h18v16H3z M7 8a2 2 0 1 0 0 4 2 2 0 0 0 0-4z M3 17l6-5 4 4 3-2 5 5",
    "aperture":"M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M12 3l5 9-5 9 M4 7h10l5 9 M4 17l5-9h10",
    "sparkles":"M12 2l2 6 6 2-6 2-2 6-2-6-6-2 6-2z M19 15v6m-3-3h6 M5 17v5m-2.5-2.5h5",
    "wand":"M3 18 16 5l3 3L6 21z M12 12l3 3 M7 3v6M4 6h6 M18 2v6m-3-3h6",
    "portrait":"M4 3h16v18H4z M12 6a4 4 0 1 0 0 8 4 4 0 0 0 0-8z M7 20v-1a5 5 0 0 1 10 0v1",
    "eye":"M2 12s4-7 10-7 10 7 10 7-4 7-10 7-10-7-10-7z M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z",
    "chat":"M3 4h18v13H9l-6 5v-5z M7 10h.01m5 0h.01m5 0h.01",
    "brain":"M12 5c-1-4-7-3-7 1-4 0-5 6-2 8-1 5 4 9 9 6 5 3 10-1 9-6 3-2 2-8-2-8 0-4-6-5-7-1z M12 5v15 M5 6l3 3m-5 5 4 1m12-9-3 3m5 5-4 1",
    "network":"M12 3a3 3 0 1 0 0 6 3 3 0 0 0 0-6z M5 16a3 3 0 1 0 0 6 3 3 0 0 0 0-6z M19 16a3 3 0 1 0 0 6 3 3 0 0 0 0-6z M12 9v3L5 16m7-4 7 4 M8 19h8",
    "bot":"M5 7h14v13H5z M12 7V3m-3 9h.01m6 0h.01 M8 16h8 M2 11v5m20-5v5",
    "memory":"M5 5h14v14H5z M9 9h6v6H9z M8 2v3m4-3v3m4-3v3 M8 19v3m4-3v3m4-3v3 M2 8h3m-3 4h3m-3 4h3m14-8h3m-3 4h3m-3 4h3",
    "workflow":"M2 3h8v6H2z M14 15h8v6h-8z M6 9v9h8m-4-3 4 3-4 3 M14 3h8v6h-8z M10 6h4",
    "key":"M8 3a5 5 0 1 0 4 8l9 9h-4v-3h-3v-3l-4-4 M6 6h.01",
    "fingerprint":"M4 9a8 8 0 0 1 16 0c0 5-1 9-3 12 M7 10a5 5 0 0 1 10 0c0 4-1 7-3 10 M10 10a2 2 0 0 1 4 0c0 4-1 6-4 9 M7 14c0 2-1 4-3 5 M3 13v2",
    "document":"M5 2h10l4 4v16H5z M15 2v5h4 M8 11h8m-8 4h8m-8 4h5",
    "spreadsheet":"M3 3h18v18H3z M3 8h18m-18 6h18 M9 8v13m6-13v13",
    "checklist":"M4 4h16v16H4z M7 9l1 1 2-2m2 1h5 M7 13l1 1 2-2m2 1h5 M7 17l1 1 2-2m2 1h5",
    "inbox":"M3 4h18l1 12v5H2v-5z M2 16h6l2 3h4l2-3h6",
    "archive":"M3 3h18v5H3z M5 8h14v13H5z M9 12h6",
    "bell":"M5 17h14l-2-4V9a5 5 0 0 0-10 0v4z M10 21h4 M12 2v2",
    "wallet":"M3 5h17v15H3z M15 10h7v6h-7a3 3 0 0 1 0-6z M17 13h.01 M3 5l13-3v3",
    "music-band":"M6 4h5v10a3 3 0 1 1-3-3h3 M15 7h6v10a3 3 0 1 1-3-3h3 M3 21h18",
    "phone":"M5 3h4l2 5-3 2a12 12 0 0 0 6 6l2-3 5 2v4a2 2 0 0 1-2 2C10 21 3 14 3 5a2 2 0 0 1 2-2z",
    "message":"M3 4h18v14H9l-6 4z M7 9h10m-10 4h7",
    "pulse":"M2 12h5l3-8 4 16 3-8h5",
    "alarm":"M7 18h10l-1-9a4 4 0 0 0-8 0z M4 18h16v3H4z M12 2v2 M4 5l2 2m14-2-2 2 M3 12h2m14 0h2",
    "scale":"M12 3v16m-5 2h10 M4 7h16 M4 7l-3 8h6z M20 7l-3 8h6z M9 4h6",
    "truck":"M2 5h12v13H2z M14 10h4l4 4v4h-8 M6 18a2 2 0 1 0 0 4 2 2 0 0 0 0-4z M18 18a2 2 0 1 0 0 4 2 2 0 0 0 0-4z",
    "weighbridge":"M2 4h12v10H2z M14 8h4l4 4v2h-8 M5 14a2 2 0 1 0 0 4 2 2 0 0 0 0-4z M18 14a2 2 0 1 0 0 4 2 2 0 0 0 0-4z M2 19h20M3 22h18",
    "resume":"M5 3h14v18H5z M10 6a2 2 0 1 0 0 4 2 2 0 0 0 0-4z M7 14v-1c0-2 6-2 6 0v1 M15 7h2m-2 3h2 M7 17h10",
    "portfolio":"M3 6h18v15H3z M8 6V3h8v3 M5 10h14v8H5z M5 17l5-5 3 3 3-2 3 4",
    "domain":"M12 2a6 6 0 1 0 0 12 6 6 0 0 0 0-12z M6 8h12 M12 2c-3 3-3 9 0 12m0-12c3 3 3 9 0 12 M3 18h18v4H3z M7 20h.01m4 0h.01",
    "graduation-cap":"M2 8 12 3l10 5-10 5z M6 10v6c3 3 9 3 12 0v-6 M22 8v8m-1 0h2"
  };
  const groups={"work":["folder","briefcase","clipboard","calendar","book","tag","bookmark","document","spreadsheet","checklist","inbox","archive","resume","portfolio","graduation-cap"],"status":["check","clock","flag","target","star","warning","question","info","bolt","heart"],"industry":["plc","sensor","gauge","calibration","cabinet","electrical","circuit","relay","motor","pump","valve","factory","conveyor","robot-arm","hard-hat","pulse","alarm","scale","truck","weighbridge"],"geo":["blueprint","compass","ruler","caliper","level","tripod","survey","contour","quarry","mountain","drill","cube","layers","grid","polyline","arc","coordinates"],"tech":["bug","code","tool","chart","settings","shield","lock","rocket","lightbulb","terminal","database","server","cloud","download","upload","git-branch","package","shield-check","translate","language","monitor","smartphone","browser","key","fingerprint","domain"],"drama":["film","clapperboard","video","microphone","headphones","music-note","speaker","play","subtitles","music-band"],"city":["map","map-pin","building","bridge","road","tree","leaf","animal","water","landscape"],"foto":["camera","palette","image","aperture","sparkles","wand","portrait","eye"],"ai":["chat","brain","network","bot","memory","workflow"],"people":["person","group","mail","globe","home","search","bell","wallet","phone","message"]};
  // Search terms contain both language names and domain synonyms, independent of UI locale.
  const searchTerms={
  "folder": "Folder Папка directory project папка директория проект",
  "briefcase": "Briefcase Портфель work job portfolio работа дело портфель",
  "check": "Check Галочка tick done approved completion готово выполнено отметка подтверждение",
  "clock": "Clock Часы time timer duration время таймер срок",
  "flag": "Flag Флаг milestone priority флаг этап приоритет",
  "bolt": "Lightning Молния lightning flash energy молния энергия",
  "bug": "Bug Ошибка defect issue error баг ошибка дефект",
  "code": "Code Код programming coding программирование код",
  "tool": "Tools Инструмент wrench инструмент ключ ремонт",
  "chart": "Chart График analytics statistics аналитика статистика график",
  "person": "Person Человек user man человек пользователь исполнитель",
  "group": "Group Группа team users команда группа люди",
  "star": "Star Звезда favorite favorite избранное важное звезда",
  "book": "Book Книга read docs manual книга руководство документация",
  "calendar": "Calendar Календарь date deadline дата срок календарь",
  "clipboard": "Clipboard Планшет tasks notes задачи блокнот планшет",
  "target": "Target Цель goal objective цель прицел",
  "settings": "Settings Настройки gear preferences настройка шестерня",
  "mail": "Mail Почта email letter почта письмо",
  "globe": "Globe Мир internet global мир глобус",
  "home": "Home Дом house main дом главная",
  "shield": "Shield Щит security protection защита безопасность",
  "lock": "Lock Замок secure privacy ключ замок доступ",
  "heart": "Heart Сердце like favorite сердце любовь избранное",
  "bookmark": "Bookmark Закладка saved bookmark закладка сохранить",
  "search": "Search Поиск find magnifier поиск лупа",
  "lightbulb": "Idea Идея idea innovation идея лампочка",
  "rocket": "Rocket Ракета launch project запуск ракета",
  "tag": "Tag Метка label метка ярлык",
  "warning": "Warning Предупреждение alert danger risk предупреждение авария риск",
  "question": "Question Вопрос help question помощь вопрос",
  "info": "Information Информация information notice информация сведения",
  "plc": "PLC controller ПЛК-контроллер automation controller plc scada контроллер асу тп кипиа",
  "sensor": "Sensor Датчик sensor instrument transmitter кипиа датчик измеритель",
  "gauge": "Pressure gauge Манометр pressure gauge instrument meter давление манометр кипиа",
  "calibration": "Calibration Калибровка calibrate metrology verification метрология поверка калибровка кипиа",
  "cabinet": "Control cabinet Шкаф управления panel enclosure cabinet шкаф автоматики щит управление асу тп",
  "electrical": "Electrical power Электрика power electricity voltage current электрика напряжение ток",
  "circuit": "Electronic circuit Электронная схема circuit electronics pcb схемотехника плата электросхема",
  "relay": "Relay Реле relay contactor switch контактор реле коммутация",
  "motor": "Electric motor Электродвигатель motor drive vfd двигатель привод электродвигатель частотник",
  "pump": "Pump Насос pump fluid hydraulic насос жидкость гидравлика",
  "valve": "Valve Клапан valve pipe pneumatic клапан задвижка пневматика трубопровод",
  "factory": "Factory Завод factory industry plant производство завод промышленность",
  "conveyor": "Conveyor Конвейер conveyor belt production транспорт лента конвейер",
  "robot-arm": "Robot arm Робот-манипулятор robot arm automation робот манипулятор автоматика",
  "hard-hat": "Hard hat Каска safety ppe helmet техника безопасности каска охрана труда",
  "blueprint": "Blueprint Чертёж cad drawing diagram schematic чертеж план схема",
  "compass": "Compass Компас navigation compass bearing азимут направление компас геодезия",
  "ruler": "Ruler Линейка ruler measurement scale линейка измерение масштаб",
  "caliper": "Caliper Штангенциркуль caliper thickness dimension штангенциркуль размер толщина",
  "level": "Spirit level Уровень level alignment horizontal уровень горизонталь нивелир",
  "tripod": "Tripod Штатив tripod total station тахеометр штатив геодезия",
  "survey": "Total station Тахеометр survey total station geodesy тахеометр геодезия съемка",
  "contour": "Contour lines Горизонтали contour topography isohypses топография горизонталь рельеф изолиния",
  "quarry": "Open pit Карьер mine quarry excavation карьер горные работы разрез",
  "mountain": "Mountain Гора mountain elevation summit гора высота отметка",
  "drill": "Drill Бур drill drilling borehole бур скважина бурение",
  "cube": "3D cube 3D-куб cube mesh 3d model threejs блендер модель куб трехмерный",
  "layers": "Layers Слои layers stack layer map слой слои карта",
  "grid": "Grid Сетка grid mesh coordinates snap сетка привязка магнит координаты",
  "polyline": "Polyline Полилиния polyline line vertex points полилиния точки вершины cad",
  "arc": "Arc Дуга arc circle curve cad дуга окружность кривая",
  "coordinates": "Coordinates Координаты xyz coordinates axis axis coordinate координаты оси точка",
  "terminal": "Terminal Терминал terminal console bash shell cli терминал консоль командная строка",
  "database": "Database База данных database db sql postgres data база данных бд хранилище",
  "server": "Server Сервер server host backend deployment сервер бэкенд хост",
  "cloud": "Cloud Облако cloud railway hosting deploy облако хостинг деплой",
  "download": "Download Загрузка download fetch import загрузка скачать импорт",
  "upload": "Upload Выгрузка upload export publish выгрузка экспорт публикация",
  "git-branch": "Git branch Git-ветка git branch merge repository github гит ветка репозиторий",
  "package": "Package Пакет release package build archive artifact пакет сборка релиз артефакт",
  "shield-check": "Verified security Проверенная защита security verify QA audit безопасность проверка аудит тест",
  "translate": "Translation Перевод translator translate translate language локализация перевод переводчик язык",
  "language": "Language Языки language multilingual letters languages языки русский китайский английский локализация",
  "monitor": "Desktop Компьютер desktop pc mac windows linux компьютер десктоп монитор",
  "smartphone": "Mobile phone Смартфон mobile phone android ios смартфон телефон андроид мобильный",
  "browser": "Web browser Браузер web browser chromium safari сайт браузер веб",
  "film": "Film Киноплёнка film movie cinema drama серия фильм кино кинопленка",
  "clapperboard": "Clapperboard Кинохлопушка clapper board video production кино съемка клип ролик",
  "camera": "Camera Фотоаппарат camera photo photography lens фотоаппарат фотография камера",
  "video": "Video camera Видеокамера video camera stream capture видео камера ролик",
  "microphone": "Microphone Микрофон microphone speech voice vocal запись микрофон речь вокал",
  "headphones": "Headphones Наушники headphones sound listening audio наушники звук музыка",
  "music-note": "Music note Нота music song melody audio track музыка песня нота трек",
  "speaker": "Speaker Динамик speaker audio sound volume динамик звук громкость",
  "play": "Play Воспроизведение play stream player watch просмотр плейер воспроизведение",
  "subtitles": "Subtitles Субтитры captions subtitles translation text субтитры текст озвучка",
  "map": "Map Карта map atlas gis карта атлас гис",
  "map-pin": "Map pin Геометка map pin marker gps location геометка адрес местоположение",
  "building": "Building Здание building city block house здание дом город фасад",
  "bridge": "Bridge Мост bridge river crossing мост река переправа",
  "road": "Road Дорога road street streetmap route driving дорога улица маршрут",
  "tree": "Tree Дерево tree forest landscape nature дерево лес растительность",
  "leaf": "Leaf Лист leaf grass plant nature лист трава растения природа",
  "animal": "Wildlife Животные wildlife animals paw fauna животные фауна след лапа",
  "water": "Water Вода water river lake weather rain вода река дождь озеро",
  "landscape": "Landscape Ландшафт terrain landscape environment relief рельеф ландшафт природа",
  "palette": "Palette Палитра palette color design texture art палитра цвет дизайн текстура",
  "image": "Image Изображение image picture photo texture изображение фотография фото картинка",
  "aperture": "Aperture Диафрагма aperture lens optics photo диафрагма объектив оптика фотолаб",
  "sparkles": "Sparkles Эффекты sparkles effects enhancement ai image эффект блеск генерация",
  "wand": "Magic wand Волшебная палочка wand edit magic generation ретушь генерация волшебная палочка",
  "portrait": "Portrait Портрет portrait face vtuber live2d avatar портрет лицо витубер аватар",
  "eye": "Eye Глаз eye view visibility viewing глаз вид видимость просмотр",
  "chat": "Chat Чат chat dialog conversation чат диалог обсуждение",
  "brain": "Brain Мозг brain ai model neural network intelligence мозг нейросеть интеллект",
  "network": "Network Связи network graph nodes agent сеть узлы граф связи",
  "bot": "Agent ИИ-агент agent bot robot ai агент бот робот ии",
  "memory": "Memory Память memory chip notes context brain память контекст заметки мозг",
  "workflow": "Workflow Процесс workflow automation pipeline process сценарий автоматизация процесс пайплайн",
  "key": "Key Ключ key auth token secret api access ключ токен доступ секрет",
  "fingerprint": "Fingerprint Отпечаток fingerprint identity verification signature биометрия отпечаток подпись идентификация",
  "document": "Document Документ document paper report specification документ отчет инструкция документация",
  "spreadsheet": "Spreadsheet Таблица spreadsheet excel table csv реестр таблица эксель документ",
  "checklist": "Checklist Чек-лист checklist test qa verification список проверка чеклист тест",
  "inbox": "Inbox Входящие inbox incoming backlog input входящие бэклог входящие задачи",
  "archive": "Archive Архив archive backup storage архив резервная копия хранение",
  "bell": "Bell Уведомление bell notification reminder уведомление напоминание сигнал",
  "wallet": "Wallet Кошелёк wallet finance budget money кошелек бюджет финансы деньги",
  "music-band": "Music band Музыкальная группа band musician instruments concert music группа музыканты концерт музыка",
  "phone": "Phone Телефон phone telephone call contact телефон звонок связь",
  "message": "Message Сообщение message sms text correspondence сообщение переписка смс",
  "pulse": "Monitoring pulse Мониторинг pulse monitor monitoring metrics heartbeat пульс мониторинг телеметрия диагностика",
  "alarm": "Alarm Аварийный сигнал alarm alert siren warning авария сигнал тревога сигнализация",
  "scale": "Scales Весы scale scales weighing mass weight весы взвешивание масса килограмм баланс",
  "truck": "Truck Грузовик truck dumptruck cargo vehicle грузовик самосвал транспорт машина",
  "weighbridge": "Truck scale Автовесовая weighbridge truck scale weighing weigh station автовесовая автомобильные весы весовая взвешивание",
  "resume": "Resume Резюме resume curriculum vitae cv candidate резюме анкета карьера вакансия",
  "portfolio": "Portfolio Портфолио portfolio projects case studies портфолио кейс проекты showcase",
  "domain": "Domain Домен domain web dns address internet домен днс адрес интернет сайт",
  "graduation-cap": "Graduation cap Учёба graduation cap education training university school обучение учеба учеба курсы университет студент образование"
};
  const normalize = v=>v.toLowerCase().normalize('NFKC').replace(/ё/g,'е').trim();
  const ns='http://www.w3.org/2000/svg', valid=c=>/^#[0-9a-f]{6}$/i.test(c||'');
  const tr=k=>t('objectIcons.'+k);
  const name=k=>tr('names.'+k);
  function glyph(icon,color,cls='object-glyph'){
    if(!Object.hasOwn(paths,icon))return null;
    const svg=document.createElementNS(ns,'svg'),p=document.createElementNS(ns,'path');
    svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('fill','none');svg.setAttribute('stroke','currentColor');svg.setAttribute('stroke-width','2');svg.setAttribute('stroke-linecap','round');svg.setAttribute('stroke-linejoin','round');svg.setAttribute('class',cls);svg.setAttribute('aria-hidden','true');svg.setAttribute('focusable','false');svg.dataset.icon=icon;
    if(valid(color))svg.style.color=color.toLowerCase();
    p.setAttribute('d',paths[icon]);svg.append(p);return svg;
  }
  function decorate(node,obj){
    if(!node)return;
    node.querySelector(':scope > .object-glyph')?.remove();
    const g=glyph(obj?.icon,obj?.icon_color);if(g)node.prepend(g);
  }
  function text(node,value,obj){node.textContent=value??'';decorate(node,obj)}
  let active=null;
  function choose(item,kind,boardTitle){
    if(active)return Promise.resolve(undefined);
    let selected=Object.hasOwn(paths,item?.icon)?item.icon:'';
    let tint=valid(item?.icon_color)?item.icon_color.toLowerCase():'';
    const dialog=document.createElement('dialog');dialog.id='objectIconPicker';dialog.className='object-icon-picker';dialog.setAttribute('aria-labelledby','objectIconHeading');
    const wrap=document.createElement('div');wrap.className='icon-picker-body';
    const make=(tag,txt,cls)=>{const n=document.createElement(tag);if(txt!=null)n.textContent=txt;if(cls)n.className=cls;return n};
    const content=make('div',null,'icon-picker-content');
    // Identify the exact persisted entity, never an unsaved editor draft.
    const title=String(item?.title??'');
    const target=kind==='card'&&item.code?item.code+' · '+title
      :kind==='list'&&boardTitle?boardTitle+' → '+title:title;
    const heading=['board','list','card'].includes(kind)&&target
      ?t('objectIcons.chooseTarget.'+kind,{name:target}):tr('choose');
    const head=make('h2',heading);head.id='objectIconHeading';head.title=heading;
    const touch=window.matchMedia('(pointer:coarse)').matches;
    // Focus a non-editable heading on touch. Opening the picker must not open
    // a keyboard (showModal itself focuses the first autofocus/focusable node).
    if(touch){head.tabIndex=-1;head.autofocus=true}
    const search=make('input');search.type='search';search.id='objectIconSearch';search.placeholder=tr('search');search.setAttribute('aria-label',tr('search'));
    const categories=make('div',null,'icon-categories'),grid=make('div',null,'icon-grid');grid.id='objectIconGrid';
    categories.setAttribute('role','group');categories.setAttribute('aria-label',tr('categories'));
    const resultCount=make('p',null,'icon-result-count');resultCount.id='objectIconCount';resultCount.setAttribute('role','status');
    const preview=make('div',null,'icon-preview');preview.id='objectIconPreview';
    const tintRow=make('div',null,'icon-tints'),colorInput=make('input');colorInput.type='color';colorInput.id='objectIconColor';colorInput.setAttribute('aria-label',tr('customTint'));
    const neutral=make('button',tr('neutral'),'btn');neutral.type='button';neutral.id='objectIconNeutral';
    const footer=make('div',null,'icon-footer');
    const cancel=make('button',tr('cancel'),'btn'),reset=make('button',tr('reset'),'btn'),save=make('button',tr('save'),'btn primary');cancel.type=reset.type=save.type='button';reset.id='objectIconReset';save.id='objectIconSave';
    let category='all';
    function paint(){
      preview.replaceChildren();const svg=glyph(selected,tint);if(svg)preview.append(svg);preview.append(make('span',selected?name(selected):tr('marker')));
      colorInput.value=tint||'#64748b';neutral.setAttribute('aria-pressed',String(!tint));
      for(const b of tintRow.querySelectorAll('[data-tint]'))b.setAttribute('aria-pressed',String(tint===b.dataset.tint));
      for(const b of grid.querySelectorAll('button')){b.setAttribute('aria-pressed',String(b.dataset.icon===selected));b.querySelector('svg').style.color=tint||''}
    }
    function draw(){
      const tokens=normalize(search.value).split(/\s+/).filter(Boolean);grid.replaceChildren();grid.scrollTop=0;
      let keys=category==='all'?Object.keys(paths):groups[category];
      keys=keys.filter(k=>{const terms=normalize(k+' '+name(k)+' '+searchTerms[k]);return tokens.every(word=>terms.includes(word))});
      resultCount.textContent=t('objectIcons.resultCount',{count:keys.length});
      for(const k of keys){const b=make('button',null,'icon-option');b.type='button';b.dataset.icon=k;b.title=name(k);b.setAttribute('aria-label',name(k));b.append(glyph(k,tint),make('span',name(k)));b.onclick=()=>{selected=k;paint()};grid.append(b)}
      if(!keys.length)grid.append(make('p',tr('empty')));
      paint();
    }
    for(const k of ['all',...Object.keys(groups)]){const b=make('button',tr('groups.'+k),'btn');b.type='button';b.dataset.category=k;b.setAttribute('aria-pressed',String(k===category));b.onclick=()=>{category=k;search.value='';for(const x of categories.children)x.setAttribute('aria-pressed',String(x===b));draw()};categories.append(b)}
    for(const c of ['#64748b','#dc2626','#ea580c','#ca8a04','#16a34a','#0d9488','#2563eb','#7c3aed','#db2777']){const b=make('button',null,'icon-swatch');b.type='button';b.dataset.tint=c;b.style.backgroundColor=c;b.setAttribute('aria-label',c);b.title=c;b.onclick=()=>{tint=c;paint()};tintRow.append(b)}
    colorInput.oninput=()=>{tint=colorInput.value;paint()}; neutral.onclick=()=>{tint='';paint()};
    tintRow.append(neutral,colorInput);
    grid.addEventListener('keydown',e=>{const delta={ArrowRight:1,ArrowLeft:-1,ArrowDown:Math.max(1,Math.round(grid.clientWidth/(grid.firstElementChild?.clientWidth||60))),ArrowUp:-Math.max(1,Math.round(grid.clientWidth/(grid.firstElementChild?.clientWidth||60))),Home:-999,End:999}[e.key];if(delta===undefined)return;const arr=[...grid.querySelectorAll('button')],i=arr.indexOf(document.activeElement);if(i<0)return;e.preventDefault();arr[Math.max(0,Math.min(arr.length-1,i+delta))]?.focus()});
    search.oninput=()=>{category='all';for(const b of categories.children)b.setAttribute('aria-pressed',String(b.dataset.category==='all'));draw()};
    const selection=make('div',null,'icon-selection');selection.append(preview,reset);
    content.append(search,categories,resultCount,grid,selection,make('small',tr('tintHint')),tintRow);
    footer.append(cancel,save);wrap.append(head,content,footer);dialog.append(wrap);document.body.append(dialog);draw();
    return new Promise(resolve=>{
      active=dialog;let value;
      cancel.onclick=()=>dialog.close();
      reset.onclick=()=>{value={icon:'',icon_color:''};dialog.close()};
      save.onclick=()=>{value={icon:selected,icon_color:tint};dialog.close()};
      const vv=window.visualViewport;
      // Some mobile keyboards resize only the visual viewport, not CSS dvh.
      // At pinch zoom leave the browser in control of magnification and pan.
      function fitViewport(){
        if(!vv)return;
        if(Math.abs(vv.scale-1)>.01){
          dialog.style.removeProperty('--icon-vh');dialog.style.removeProperty('--icon-vtop');return;
        }
        dialog.style.setProperty('--icon-vh',vv.height+'px');
        dialog.style.setProperty('--icon-vtop',vv.offsetTop+'px');
      }
      vv?.addEventListener('resize',fitViewport);vv?.addEventListener('scroll',fitViewport);
      dialog.addEventListener('close',()=>{
        vv?.removeEventListener('resize',fitViewport);vv?.removeEventListener('scroll',fitViewport);
        active=null;dialog.remove();resolve(value);
      },{once:true});
      fitViewport();dialog.showModal();(touch?head:search).focus({preventScroll:true});
    });
  }
  window.objectIcons={glyph,decorate,text,choose,keys:Object.freeze(Object.keys(paths))};
})();
