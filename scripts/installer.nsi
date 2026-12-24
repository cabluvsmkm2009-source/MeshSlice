; NSIS installer for MeshSlice (Windows x64). Build with:
;   makensis -DAPP_VERSION=<version> -DOUT_FILE=<setup.exe> -DSTAGE_DIR=<folder with MeshSlice> installer.nsi
!include "MUI2.nsh"
!include "nsDialogs.nsh"
!include "LogicLib.nsh"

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

; Desktop icon choice: 1 = create a desktop shortcut, 0 = no desktop shortcut.
Var DesktopIcon
Var DesktopCheckbox

!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_RUN "$INSTDIR\MeshSlice.exe"
!define MUI_FINISHPAGE_RUN_TEXT "Start MeshSlice"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
Page custom DesktopPageCreate DesktopPageLeave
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

Function .onInit
  ; Keep the earlier choice when MeshSlice is already installed, so updates do not change the desktop icon.
  ; A new install starts with the box checked.
  ReadRegStr $0 HKCU "Software\MeshSlice" "DesktopIcon"
  ${If} $0 == "0"
    StrCpy $DesktopIcon "0"
  ${Else}
    StrCpy $DesktopIcon "1"
  ${EndIf}
FunctionEnd

Function DesktopPageCreate
  !insertmacro MUI_HEADER_TEXT "Shortcuts" "Choose if you want a MeshSlice icon on the desktop."
  nsDialogs::Create 1018
  Pop $0
  ${If} $0 == error
    Abort
  ${EndIf}
  ${NSD_CreateLabel} 0 0 100% 24u "Setup adds MeshSlice to the Start menu. Do you want a MeshSlice icon on the desktop too?"
  Pop $0
  ${NSD_CreateCheckbox} 0 30u 100% 12u "Create a desktop icon"
  Pop $DesktopCheckbox
  ${If} $DesktopIcon == "1"
    ${NSD_Check} $DesktopCheckbox
  ${EndIf}
  ${NSD_CreateLabel} 0 48u 100% 24u "MeshSlice remembers this choice for updates."
  Pop $0
  nsDialogs::Show
FunctionEnd

Function DesktopPageLeave
  ${NSD_GetState} $DesktopCheckbox $0
  ${If} $0 == ${BST_CHECKED}
    StrCpy $DesktopIcon "1"
  ${Else}
    StrCpy $DesktopIcon "0"
  ${EndIf}
FunctionEnd

Section "MeshSlice" SecInstall
  SectionIn RO
  SetOutPath "$INSTDIR"
  File /r "${STAGE_DIR}/MeshSlice/*.*"
  WriteUninstaller "$INSTDIR\uninstall.exe"
  ; Every install adds the Start menu icon. The desktop icon follows the Shortcuts page
  ; (or the saved choice when Setup runs without pages, for example a silent update).
  CreateShortCut "$SMPROGRAMS\MeshSlice.lnk" "$INSTDIR\MeshSlice.exe"
  ${If} $DesktopIcon == "1"
    CreateShortCut "$DESKTOP\MeshSlice.lnk" "$INSTDIR\MeshSlice.exe"
  ${Else}
    Delete "$DESKTOP\MeshSlice.lnk"
  ${EndIf}
  WriteRegStr HKCU "Software\MeshSlice" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "Software\MeshSlice" "DesktopIcon" "$DesktopIcon"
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
