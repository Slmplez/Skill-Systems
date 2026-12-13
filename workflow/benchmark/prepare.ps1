$ErrorActionPreference='Stop'
$lock=Get-Content 'workflow/benchmark/corpus.json' -Raw | ConvertFrom-Json
function Invoke-Git {
  git @args
  if($LASTEXITCODE -ne 0){ throw 'Git corpus setup failed' }
}
if(!(Test-Path (Join-Path $lock.checkout '.git'))){
  Invoke-Git -c core.longpaths=true clone --filter=blob:none --no-checkout $lock.repo $lock.checkout
}
Invoke-Git -C $lock.checkout config core.longpaths true
Invoke-Git -C $lock.checkout config core.autocrlf false
Invoke-Git -C $lock.checkout config core.hooksPath .git/no-hooks
Invoke-Git -C $lock.checkout sparse-checkout set --cone skills
Invoke-Git -C $lock.checkout checkout --detach $lock.commit
