@echo off
if "%~1"=="--version" (
  echo agy 0.0.0
  exit /b 0
)
echo {"status":"ERROR","error":"Eligibility check failed"}
exit /b 1
