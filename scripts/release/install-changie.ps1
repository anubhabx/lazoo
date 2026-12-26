#Requires -Version 7
# Runner-local tool only. Both hashes come from the v1.27.0 release asset digests.
$ErrorActionPreference = 'Stop'
if (!$env:RUNNER_TEMP -or !$env:GITHUB_PATH) { throw 'This script is for GitHub-hosted runners.' }
if ($IsWindows) {
    $asset = 'changie_1.27.0_windows_amd64.zip'
    $sha = 'b2b21545646efc16b080187652e8c34ac75307914d9f06bed22c11b6965a1232'
} elseif ($IsLinux) {
    $asset = 'changie_1.27.0_linux_amd64.tar.gz'
    $sha = 'c913a4147606a1a4e692ae232b99af5b8c539416f5110d7e94cff431d0b3d685'
} else { throw 'Use a standard Linux or Windows x64 runner.' }
$file = Join-Path $env:RUNNER_TEMP $asset
$bin = Join-Path $env:RUNNER_TEMP 'changie-bin'
New-Item -ItemType Directory -Path $bin -Force | Out-Null
Invoke-WebRequest -Uri "https://github.com/miniscruff/changie/releases/download/v1.27.0/$asset" -OutFile $file
if ((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne $sha) { throw 'Changie checksum mismatch.' }
if ($IsWindows) { Expand-Archive -LiteralPath $file -DestinationPath $bin }
else {
    tar -xzf $file -C $bin changie
    if ($LASTEXITCODE) { throw 'Changie extraction failed.' }
}
Add-Content -LiteralPath $env:GITHUB_PATH -Value $bin
