import { readFile, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { os } from '../os.ts';
import { powershell } from '../powershell.ts';

// Windows ships a PDF rasterizer. Pass it only the single-page snapshot in
// Uuli's temporary directory. No browser, PDF application or file association.
const render = String.raw`
# Drop WinRT references and drain their finalizers before PowerShell tears
# down COM. Otherwise Windows on ARM can crash after writing a valid PNG.
& {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $storage = [Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime]
  $pdf = [Windows.Data.Pdf.PdfDocument,Windows.Data.Pdf,ContentType=WindowsRuntime]
  $task = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and
    $_.GetParameters()[0].ParameterType.Name -like 'IAsyncOperation?1'
  }
  function Wait-Result($operation, $type) {
    $task.MakeGenericMethod($type).Invoke($null, @($operation)).GetAwaiter().GetResult()
  }
  $file = Wait-Result ($storage::GetFileFromPathAsync($in.page)) $storage
  $doc = Wait-Result ($pdf::LoadFromFileAsync($file)) $pdf
  $page = $doc.GetPage(0)
  $stream = [Windows.Storage.Streams.InMemoryRandomAccessStream,Windows.Storage.Streams,ContentType=WindowsRuntime]::new()
  try {
    $options = [Windows.Data.Pdf.PdfPageRenderOptions,Windows.Data.Pdf,ContentType=WindowsRuntime]::new()
    $scale = 1600.0 / [Math]::Max($page.Size.Width, $page.Size.Height)
    $options.DestinationWidth = [Math]::Max(1.0, [Math]::Round($page.Size.Width * $scale))
    $options.DestinationHeight = [Math]::Max(1.0, [Math]::Round($page.Size.Height * $scale))
    $render = $page.RenderToStreamAsync($stream, $options)
    $action = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
      $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and
      $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction'
    }
    [void]$action.Invoke($null, @($render)).GetAwaiter().GetResult()
    if ($stream.Size -gt 67108864) { throw 'Image too large' }
    $stream.Seek(0)
    $out = [IO.File]::Open($in.output, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write)
    try {
      # The system rasterizer applies the display scale after the requested size.
      Add-Type -AssemblyName System.Drawing
      $source = [System.IO.WindowsRuntimeStreamExtensions]::AsStreamForRead($stream)
      $image = [System.Drawing.Image]::FromStream($source)
      try {
        if ([Math]::Max($image.Width, $image.Height) -le 1600) {
          $source.Position = 0
          $source.CopyTo($out)
        } else {
          $scaled = [System.Drawing.Bitmap]::new($image, [int]$options.DestinationWidth, [int]$options.DestinationHeight)
          try { $scaled.Save($out, [System.Drawing.Imaging.ImageFormat]::Png) }
          finally { $scaled.Dispose() }
        }
      } finally { $image.Dispose() }
    }
    finally { $out.Dispose() }
  } finally {
    $stream.Dispose()
    $page.Dispose()
  }
}
[GC]::Collect()
[GC]::WaitForPendingFinalizers()
`;

export async function windowsPdfPreview(page: string): Promise<Buffer | null> {
  if (os !== 'win32') return null;
  const output = join(dirname(page), 'preview.png');
  const result = await powershell(render, { input: { page, output }, timeoutMs: 30_000 });
  if (!result.ok) return null;
  const bytes = await readFile(output);
  return bytes.length > 24 &&
    bytes.toString('hex', 0, 8) === '89504e470d0a1a0a' &&
    bytes.readUInt32BE(16) <= 1600 &&
    bytes.readUInt32BE(20) <= 1600
    ? bytes
    : null;
}

// Use the Windows imaging codecs in a bounded, hidden process. Never pass a path
// to the PowerShell parser. Draw into a new bitmap so private metadata is discarded.
const image = String.raw`
Add-Type -AssemblyName System.Drawing
function Check-Size([double]$w,[double]$h) {
  if ($w -lt 1 -or $h -lt 1 -or $w -gt 20000 -or $h -gt 20000 -or $w*$h -gt 50000000) { throw 'Image too large' }
}
$stream = [IO.File]::OpenRead($in.source)
try {
  if ($stream.Length -gt 104857600) { throw 'Image too large' }
  $header = [byte[]]::new(8)
  if ($stream.Read($header,0,8) -ne 8 -or [BitConverter]::ToString($header) -notmatch '^(89-50-4E-47-0D-0A-1A-0A|FF-D8-FF|47-49-46-38|42-4D|49-49-2A-00|4D-4D-00-2A)') { throw 'Unsupported image' }
  $stream.Position = 0
  $pic = [Drawing.Image]::FromStream($stream,$false,$false)
  try {
    Check-Size $pic.Width $pic.Height
    if ($pic.PropertyIdList -contains 274) {
      $orientation = [BitConverter]::ToUInt16($pic.GetPropertyItem(274).Value,0)
      if ($orientation -ge 2 -and $orientation -le 8) {
        $turn = @(0,0,4,2,6,5,1,7,3)[$orientation]
        $pic.RotateFlip([Drawing.RotateFlipType]$turn)
      }
    }
    $q = $in.request
    $cw = $pic.Width
    $ch = $pic.Height
    if ($q.cropWidth) {
      $cw = [int]$q.cropWidth
      $ch = [int]$q.cropHeight
      Check-Size $cw $ch
      if ($cw -gt $pic.Width -or $ch -gt $pic.Height) { throw 'Invalid crop' }
    }
    $w = [int]$q.width
    $h = [int]$q.height
    if (!$w -and !$h) { $w = $cw; $h = $ch }
    elseif (!$w) { $w = [int][Math]::Max(1.0,[Math]::Round($h*$cw/$ch)) }
    elseif (!$h) { $h = [int][Math]::Max(1.0,[Math]::Round($w*$ch/$cw)) }
    if ($q.max -and [Math]::Max($w,$h) -gt $q.max) {
      $factor = $q.max / [Math]::Max($w,$h)
      $w = [int][Math]::Max(1.0,[Math]::Round($w*$factor))
      $h = [int][Math]::Max(1.0,[Math]::Round($h*$factor))
    }
    Check-Size $w $h
    $result = [Drawing.Bitmap]::new($w,$h)
    try {
      $graphics = [Drawing.Graphics]::FromImage($result)
      try {
        if ($in.format -in 'jpeg','bmp') { $graphics.Clear([Drawing.Color]::White) }
        $graphics.InterpolationMode = [Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
        $dest = [Drawing.Rectangle]::new(0,0,$w,$h)
        $x = [int][Math]::Floor(($pic.Width-$cw)/2)
        $y = [int][Math]::Floor(($pic.Height-$ch)/2)
        $graphics.DrawImage($pic,$dest,$x,$y,$cw,$ch,[Drawing.GraphicsUnit]::Pixel)
      } finally { $graphics.Dispose() }
      $format = $in.format
      $out = [IO.File]::Open($in.output,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write)
      try { $result.Save($out,[Drawing.Imaging.ImageFormat]::$format) }
      finally { $out.Dispose() }
      Write-Output "$w $h"
    } finally { $result.Dispose() }
  } finally { $pic.Dispose() }
} finally { $stream.Dispose() }
`;

export async function windowsImage(
  source: string,
  output: string,
  format: string,
  request: {
    max?: number;
    width?: number;
    height?: number;
    cropWidth?: number;
    cropHeight?: number;
  }
) {
  if (os !== 'win32' || !['jpeg', 'png', 'tiff', 'bmp', 'gif'].includes(format)) return null;
  const result = await powershell(image, {
    input: { source, output, format, request },
    timeoutMs: 30000
  });
  const size = /^(\d+) (\d+)$/.exec(result.stdout.trim());
  if (!result.ok || !size) return null;
  const file = await stat(output);
  if (!file.isFile() || file.size === 0 || file.size > 100 * 1024 * 1024) return null;
  return { bytes: await readFile(output), detail: size[1] + ' × ' + size[2] };
}
