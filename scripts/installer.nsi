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
; A file that cannot be replaced ends Setup. Skipping it would leave a mix of two versions.
AllowSkipFiles off

; Desktop icon choice: 1 = create a desktop shortcut, 0 = no desktop shortcut.
Var DesktopIcon
Var DesktopCheckbox

; Updates. The app starts a small helper from its own MeshSlice.exe, and that starts Setup.
; From 0.8.5 on the helper starts "Setup /S /UPDATE" and ends. Setup then waits until the app is closed,
; installs, and opens the app again; after a failure it leaves a note, which the old version reads and shows.
; Up to 0.8.4 the helper starts "Setup /S" and stays until Setup ends, so its MeshSlice.exe cannot be replaced. Such a
; helper also takes Setup with it when it ends. So Setup starts itself again with /UPDATE /HELPER=<process id>, and
; that second Setup, which does not depend on the helper, ends the helper first.
Var Update
Var Helper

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

; $0 = process id in, $1 = 1 when that process is the MeshSlice.exe of this folder, $2 = open handle to it.
Function OpenHelper
  StrCpy $1 0
  ; 0x101001 = wait for it, end it, and read its name.
  System::Call 'kernel32::OpenProcess(i 0x101001, i 0, i r0) p.r2'
  ${If} $2 P<> 0
    System::Call 'kernel32::QueryFullProcessImageName(p r2, i 0, t .r3, *i ${NSIS_MAX_STRLEN} r6) i.r4'
    ${If} $4 <> 0
    ${AndIf} $3 == "$INSTDIR\MeshSlice.exe"
      StrCpy $1 1
    ${Else}
      System::Call 'kernel32::CloseHandle(p r2)'
    ${EndIf}
  ${EndIf}
FunctionEnd

; Started by the helper of a version up to 0.8.4: go on in a Setup of its own.
Function LeaveOldHelper
  ; The process that started this one.
  System::Call '*(p,p,p,p,p,p) p.r5'
  System::Call 'ntdll::NtQueryInformationProcess(p -1, i 0, p r5, i 24, p 0) i.r6'
  System::Call '*$5(p,p,p,p,p,p.r0)'
  System::Free $5
  ${If} $6 <> 0
    Return
  ${EndIf}
  Call OpenHelper
  ${If} $1 <> 1
    Return
  ${EndIf}
  System::Call 'kernel32::CloseHandle(p r2)'
  ClearErrors
  Exec '"$EXEPATH" /S /UPDATE /HELPER=$0 /D=$INSTDIR'
  ${IfNot} ${Errors}
    ; The second Setup ends the helper, and this one with it.
    Sleep 60000
  ${EndIf}
  SetErrorLevel 4
  Quit
FunctionEnd

Function EndOldHelper
  StrCpy $0 $Helper
  Call OpenHelper
  ${If} $1 = 1
    System::Call 'kernel32::TerminateProcess(p r2, i 0)'
    System::Call 'kernel32::WaitForSingleObject(p r2, i 10000)'
    System::Call 'kernel32::CloseHandle(p r2)'
  ${EndIf}
FunctionEnd

; Leave the note for the app that opens next, and open it. $0 = code
Function UpdateFailed
  ${If} $Update == "1"
    StrCpy $Update "0"
    FileOpen $1 "$EXEDIR\update-failed.json" w
    FileWrite $1 '{"code":$0}'
    FileClose $1
    ${If} ${FileExists} "$INSTDIR\MeshSlice.exe"
      Exec '"$INSTDIR\MeshSlice.exe"'
    ${EndIf}
  ${EndIf}
FunctionEnd

Function .onInstFailed
  StrCpy $0 2
  Call UpdateFailed
FunctionEnd

; Windows does not let anyone write to a program that runs. Nothing is changed before it is closed.
Function WaitUntilClosed
  StrCpy $1 0
  ${Do}
    ${IfNot} ${FileExists} "$INSTDIR\MeshSlice.exe"
      Return
    ${EndIf}
    ClearErrors
    FileOpen $0 "$INSTDIR\MeshSlice.exe" a
    ${IfNot} ${Errors}
      FileClose $0
      Return
    ${EndIf}
    ${If} ${Silent}
      IntOp $1 $1 + 1
      ${If} $1 >= 60
        StrCpy $0 3
        Call UpdateFailed
        SetErrorLevel 3
        Abort
      ${EndIf}
      Sleep 500
    ${Else}
      MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "MeshSlice Studio is open. Close it, also its icon by the clock, and click Retry." IDRETRY +2
      Abort "MeshSlice Studio was still open. Close it and run Setup again."
    ${EndIf}
  ${Loop}
FunctionEnd

Function .onInit
  ${If} ${Silent}
    Call UseOwnFolder
  ${EndIf}
  ; The helper runs MeshSlice.exe as Node. An app that is opened from here must not.
  System::Call 'kernel32::SetEnvironmentVariable(t "ELECTRON_RUN_AS_NODE", p 0)'
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "/UPDATE" $R1
  ${IfNot} ${Errors}
    StrCpy $Update "1"
    ClearErrors
    ${GetOptions} $R0 "/HELPER=" $Helper
    ${If} $Helper != ""
      Call EndOldHelper
    ${EndIf}
  ${ElseIf} ${Silent}
    Call LeaveOldHelper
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
  Call WaitUntilClosed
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
  ${If} $Update == "1"
    Exec '"$INSTDIR\MeshSlice.exe"'
  ${EndIf}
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
