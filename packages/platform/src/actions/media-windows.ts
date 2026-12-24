import { readFile } from 'node:fs/promises';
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
