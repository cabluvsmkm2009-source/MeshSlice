; NSIS installer for MeshSlice (Windows x64). Build with:
;   makensis -DAPP_VERSION=<version> -DOUT_FILE=<setup.exe> -DSTAGE_DIR=<folder with MeshSlice> installer.nsi
!include "MUI2.nsh"

!ifndef APP_VERSION
  !define APP_VERSION "0.0.0"
!endif
!ifndef OUT_FILE
  !define OUT_FILE "MeshSlice-setup.exe"
!endif
!ifndef STAGE_DIR
  !define STAGE_DIR "."
!endif
!ifndef APP_FILE_VERSION
  !define APP_FILE_VERSION "0.0.0.0"
!endif
!ifndef APP_SIZE_KB
  !define APP_SIZE_KB 0
!endif

Name "MeshSlice"
Caption "Install MeshSlice ${APP_VERSION}"
OutFile "${OUT_FILE}"
InstallDir "$LOCALAPPDATA\Programs\MeshSlice"
InstallDirRegKey HKCU "Software\MeshSlice" "InstallDir"
RequestExecutionLevel user

!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_RUN "$INSTDIR\MeshSlice.exe"
!define MUI_FINISHPAGE_RUN_TEXT "Start MeshSlice"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

VIProductVersion "${APP_FILE_VERSION}"
VIAddVersionKey /LANG=1033 "ProductName" "MeshSlice"
VIAddVersionKey /LANG=1033 "FileDescription" "MeshSlice Setup"
VIAddVersionKey /LANG=1033 "FileVersion" "${APP_VERSION}"
VIAddVersionKey /LANG=1033 "ProductVersion" "${APP_VERSION}"
VIAddVersionKey /LANG=1033 "CompanyName" "MeshSlice"
VIAddVersionKey /LANG=1033 "LegalCopyright" "MeshSlice"

Section "MeshSlice" SecInstall
  SectionIn RO
  SetOutPath "$INSTDIR"
  File /r "${STAGE_DIR}/MeshSlice/*.*"
  WriteUninstaller "$INSTDIR\uninstall.exe"
  CreateShortCut "$SMPROGRAMS\MeshSlice.lnk" "$INSTDIR\MeshSlice.exe"
  CreateShortCut "$DESKTOP\MeshSlice.lnk" "$INSTDIR\MeshSlice.exe"
  WriteRegStr HKCU "Software\MeshSlice" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\MeshSlice" "DisplayName" "MeshSlice"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\MeshSlice" "DisplayIcon" "$INSTDIR\MeshSlice.exe"
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\MeshSlice" "EstimatedSize" ${APP_SIZE_KB}
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\MeshSlice" "DisplayVersion" "${APP_VERSION}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\MeshSlice" "Publisher" "MeshSlice"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\MeshSlice" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\MeshSlice" "UninstallString" '"$INSTDIR\uninstall.exe"'
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\MeshSlice" "NoModify" 1
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\MeshSlice" "NoRepair" 1
SectionEnd

Section "Uninstall"
  Delete "$SMPROGRAMS\MeshSlice.lnk"
  Delete "$DESKTOP\MeshSlice.lnk"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\MeshSlice"
  DeleteRegKey HKCU "Software\MeshSlice"
  RMDir /r "$INSTDIR"
SectionEnd
