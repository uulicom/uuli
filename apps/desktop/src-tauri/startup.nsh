; Keep startup preferences during an update and leave other installations alone.
!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
    Push $0
    ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "ai.uuli.desktop"
    ${If} $0 == '$\"$INSTDIR\${MAINBINARYNAME}.exe$\"'
      DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "ai.uuli.desktop"
    ${EndIf}
    Pop $0
  ${EndIf}
!macroend
