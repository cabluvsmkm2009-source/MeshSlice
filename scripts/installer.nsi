; NSIS installer for MeshSlice Studio (Windows x64). Build with:
;   makensis -DAPP_VERSION=<version> -DOUT_FILE=<setup.exe> -DSTAGE_DIR=<folder with MeshSlice> installer.nsi
!include "MUI2.nsh"
!include "nsDialogs.nsh"
!include "LogicLib.nsh"
!include "FileFunc.nsh"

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
!ifndef ICON_FILE
  !define ICON_FILE "icon.ico"
!endif
; Lines that delete each file and folder of the app, made by package.ts from what is packed.
!ifndef UNINSTALL_LIST
  !error "Set UNINSTALL_LIST to the file with the delete lines."
!endif

Name "MeshSlice Studio"
Caption "Install MeshSlice Studio ${APP_VERSION}"
OutFile "${OUT_FILE}"
InstallDir "$LOCALAPPDATA\Programs\MeshSlice"
InstallDirRegKey HKCU "Software\MeshSlice" "InstallDir"
RequestExecutionLevel user

; Desktop icon choice: 1 = create a desktop shortcut, 0 = no desktop shortcut.
Var DesktopIcon
Var DesktopCheckbox

!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_RUN "$INSTDIR\MeshSlice.exe"
!define MUI_FINISHPAGE_RUN_TEXT "Start MeshSlice Studio"
!define MUI_ICON "${ICON_FILE}"
!define MUI_UNICON "${ICON_FILE}"
Icon "${ICON_FILE}"
UninstallIcon "${ICON_FILE}"
!insertmacro MUI_PAGE_WELCOME
!define MUI_PAGE_CUSTOMFUNCTION_LEAVE UseOwnFolder
!insertmacro MUI_PAGE_DIRECTORY
Page custom DesktopPageCreate DesktopPageLeave
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

VIProductVersion "${APP_FILE_VERSION}"
VIAddVersionKey /LANG=1033 "ProductName" "MeshSlice Studio"
VIAddVersionKey /LANG=1033 "FileDescription" "MeshSlice Studio Setup"
VIAddVersionKey /LANG=1033 "FileVersion" "${APP_VERSION}"
VIAddVersionKey /LANG=1033 "ProductVersion" "${APP_VERSION}"
VIAddVersionKey /LANG=1033 "CompanyName" "MeshSlice Studio"
VIAddVersionKey /LANG=1033 "LegalCopyright" "MeshSlice Studio"

; Always install into a folder of its own, also when a person picks one with other files in it.
; A folder that already has MeshSlice stays as it is, so an update does not make a second copy.
Function UseOwnFolder
  ${GetFileName} "$INSTDIR" $0
  ${If} $0 != "MeshSlice"
  ${AndIfNot} ${FileExists} "$INSTDIR\MeshSlice.exe"
    StrCpy $0 "$INSTDIR" 1 -1
    ${If} $0 == "\"
      StrCpy $INSTDIR "$INSTDIR" -1
    ${EndIf}
    StrCpy $INSTDIR "$INSTDIR\MeshSlice"
  ${EndIf}
FunctionEnd

Function .onInit
  ${If} ${Silent}
    Call UseOwnFolder
  ${EndIf}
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
  !insertmacro MUI_HEADER_TEXT "Shortcuts" "Choose if you want a MeshSlice Studio icon on the desktop."
  nsDialogs::Create 1018
  Pop $0
  ${If} $0 == error
    Abort
  ${EndIf}
  ${NSD_CreateLabel} 0 0 100% 24u "Setup adds MeshSlice Studio to the Start menu. Do you want a MeshSlice Studio icon on the desktop too?"
  Pop $0
  ${NSD_CreateCheckbox} 0 30u 100% 12u "Create a desktop icon"
  Pop $DesktopCheckbox
  ${If} $DesktopIcon == "1"
    ${NSD_Check} $DesktopCheckbox
  ${EndIf}
  ${NSD_CreateLabel} 0 48u 100% 24u "MeshSlice Studio remembers this choice for updates."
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

Section "MeshSlice Studio" SecInstall
  SectionIn RO
  SetOutPath "$INSTDIR"
  File /r "${STAGE_DIR}/MeshSlice/*.*"
  WriteUninstaller "$INSTDIR\uninstall.exe"
  ; Every install adds the Start menu icon. The desktop icon follows the Shortcuts page
  ; (or the saved choice when Setup runs without pages, for example a silent update).
  ; Remove the shortcut names from builds before the rename.
  Delete "$SMPROGRAMS\MeshSlice Studio.lnk"
  Delete "$DESKTOP\MeshSlice Studio.lnk"
  CreateShortCut "$SMPROGRAMS\MeshSlice Studio.lnk" "$INSTDIR\MeshSlice.exe" "" "$INSTDIR\MeshSlice.ico"
  ${If} $DesktopIcon == "1"
    CreateShortCut "$DESKTOP\MeshSlice Studio.lnk" "$INSTDIR\MeshSlice.exe" "" "$INSTDIR\MeshSlice.ico"
  ${Else}
    Delete "$DESKTOP\MeshSlice Studio.lnk"
  ${EndIf}
  WriteRegStr HKCU "Software\MeshSlice" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "Software\MeshSlice" "DesktopIcon" "$DesktopIcon"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\MeshSlice" "DisplayName" "MeshSlice Studio"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\MeshSlice" "DisplayIcon" "$INSTDIR\MeshSlice.ico"
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\MeshSlice" "EstimatedSize" ${APP_SIZE_KB}
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\MeshSlice" "DisplayVersion" "${APP_VERSION}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\MeshSlice" "Publisher" "MeshSlice Studio"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\MeshSlice" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\MeshSlice" "UninstallString" '"$INSTDIR\uninstall.exe"'
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\MeshSlice" "NoModify" 1
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\MeshSlice" "NoRepair" 1
SectionEnd

Section "Uninstall"
  Delete "$SMPROGRAMS\MeshSlice Studio.lnk"
  Delete "$DESKTOP\MeshSlice Studio.lnk"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\MeshSlice"
  DeleteRegKey HKCU "Software\MeshSlice"
  ; Only what Setup put there: the folder can hold files of the person too. The folder itself goes when it is empty.
  !include "${UNINSTALL_LIST}"
  Delete "$INSTDIR\uninstall.exe"
  RMDir "$INSTDIR"
SectionEnd
