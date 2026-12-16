import fs from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'

const root = path.resolve('public/ui')

/**
 * max: number = max edge; [w,h] = fit inside; null = compress only.
 * Icons are tiny on screen; panels keep ~2× display size.
 */
const RULES = [
  { test: (f) => /weather_(auto|clear|rain|thunder|storm)\.png$/i.test(f), max: 256 },
  { test: (f) => /god_chat_icon\.png$/i.test(f), max: 256 },
  { test: (f) => /genesis[/\\](voice|senses|body|instinct|memory)\.png$/i.test(f), max: 256 },
  { test: (f) => /findings[/\\][^/\\]+\.png$/i.test(f), max: 256 },
  { test: (f) => /chat_panel[/\\](send_button|man_avatar|god_avatar)\.png$/i.test(f), max: 256 },
  { test: (f) => /weather_panel[/\\]weather_slot(_active)?\.png$/i.test(f), max: 256 },
  // Chronicle (~23rem panel) — 2× display headroom
  { test: (f) => /chronicle_panel[/\\]chronicle_panel\.png$/i.test(f), max: [768, 1536] },
  { test: (f) => /chronicle_panel[/\\]chronicle_header\.png$/i.test(f), max: [896, 192] },
  { test: (f) => /chronicle_panel[/\\](concept_card|entry_row|section_divider)\.png$/i.test(f), max: [1024, 128] },
  { test: (f) => /chronicle_panel[/\\]gift_socket\.png$/i.test(f), max: 256 },
  { test: (f) => /chronicle_panel[/\\]latest_button\.png$/i.test(f), max: [176, 64] },
  { test: (f) => /chronicle_panel[/\\]scrollbar_thumb\.png$/i.test(f), max: [48, 512] },
  {
    test: (f) =>
      /(^|[/\\])(bag_pack|settings|sickness|skip|mute_on|mute_off|logo|poison)\.png$/i.test(f),
    max: null,
  },
  { test: (f) => /weather_panel[/\\]weather_panel\.png$/i.test(f), max: [1024, 256] },
  { test: (f) => /chat_panel[/\\]chat_input_field\.png$/i.test(f), max: [1024, 128] },
  { test: (f) => /chat_panel[/\\]god_chat_panel\.png$/i.test(f), max: [768, 1024] },
  // ~50% for border-image (CSS slices must scale the same)
  { test: (f) => /chat_panel[/\\](god|man)_bubble\.png$/i.test(f), max: [888, 296] },
  { test: (f) => /button_frame\.png$/i.test(f), max: [720, 210] },
  { test: (f) => /logo_with_title\.png$/i.test(f), max: [560, 175] },
  // Unused masters (app uses src/assets/*.webp) — shrink hard, keep files
  { test: (f) => /[/\\]inventory[/\\]/i.test(f), max: 512 },
  { test: (f) => /[/\\]stats[/\\]/i.test(f), max: [1024, 128] },
  { test: (f) => /menu_frame\.png$/i.test(f), max: [652, 916] },
]

function walk(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name)
    if (ent.isDirectory()) walk(p, out)
    else if (/\.png$/i.test(ent.name)) out.push(p)
  }
  return out
}

function ruleFor(file) {
  for (const r of RULES) if (r.test(file)) return r
  return { max: 1024 }
}

const files = walk(root)
let before = 0
let after = 0
const rows = []

for (const file of files) {
  const buf = fs.readFileSync(file)
  before += buf.length
  const meta = await sharp(buf).metadata()
  const rule = ruleFor(file)
  let pipeline = sharp(buf).ensureAlpha()
  let tw = meta.width
  let th = meta.height

  if (rule.max != null) {
    const maxW = Array.isArray(rule.max) ? rule.max[0] : rule.max
    const maxH = Array.isArray(rule.max) ? rule.max[1] : rule.max
    if (meta.width > maxW || meta.height > maxH) {
      const scale = Math.min(maxW / meta.width, maxH / meta.height, 1)
      tw = Math.max(1, Math.round(meta.width * scale))
      th = Math.max(1, Math.round(meta.height * scale))
      pipeline = pipeline.resize({
        width: tw,
        height: th,
        fit: 'fill',
        kernel: sharp.kernel.lanczos3,
      })
    }
  }

  let final = await pipeline
    .png({ compressionLevel: 9, adaptiveFiltering: true })
    .toBuffer()

  try {
    const pal = await sharp(final)
      .png({ compressionLevel: 9, palette: true, quality: 100, effort: 10 })
      .toBuffer()
    if (pal.length < final.length * 0.92) final = pal
  } catch {
    /* keep RGBA */
  }

  fs.writeFileSync(file, final)
  after += final.length
  rows.push({
    file: path.relative(process.cwd(), file).replace(/\\/g, '/'),
    fromKB: Math.round(buf.length / 1024),
    toKB: Math.round(final.length / 1024),
    dim:
      tw !== meta.width || th !== meta.height
        ? `${meta.width}x${meta.height} → ${tw}x${th}`
        : `${meta.width}x${meta.height}`,
  })
}

rows.sort((a, b) => b.fromKB - a.fromKB)
console.table(rows)
console.log(
  `TOTAL ${Math.round(before / 1024)} KB → ${Math.round(after / 1024)} KB (${Math.round((1 - after / before) * 100)}% smaller)`,
)
