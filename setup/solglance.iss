; SolGlance installer (per-user)
#define AppName "SolGlance"
#define AppPublisher "mk84labs"
#define AppExe "SolGlanceHost.exe"

[Setup]
AppId={{8E3B2C1A-6F4D-4B7E-9A21-5C0D3E7F1A22}
AppName={#AppName}
AppVersion=1.0.0
AppPublisher={#AppPublisher}
DefaultDirName={localappdata}\SolGlance
DefaultGroupName={#AppName}
PrivilegesRequired=lowest
OutputDir=out
OutputBaseFilename=SolGlance-Setup
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
DisableProgramGroupPage=yes
DisableDirPage=yes
UsePreviousAppDir=no
UninstallDisplayName={#AppName}

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "autostart"; Description: "Start with Windows"; GroupDescription: "Startup:"; Flags: unchecked
Name: "desktopicon"; Description: "Create a desktop shortcut"; GroupDescription: "Additional icons:"; Flags: unchecked

[Files]
Source: "payload\SolGlanceHost.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\app.py"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\run.bat"; DestDir: "{app}"; Flags: ignoreversion skipifsourcedoesntexist
Source: "..\requirements.txt"; DestDir: "{app}"; Flags: ignoreversion skipifsourcedoesntexist
Source: "..\.env.example"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\web\*"; DestDir: "{app}\web"; Flags: ignoreversion recursesubdirs createallsubdirs; Excludes: ".env,.env.*,__pycache__,__pycache__\*,.git\*,cache,cache\*"
Source: "..\solglance\*"; DestDir: "{app}\solglance"; Flags: ignoreversion recursesubdirs createallsubdirs; Excludes: "__pycache__,__pycache__\*,.env,.env.*,*.pyc,cache,cache\*"

[Icons]
Name: "{userprograms}\{#AppName}\{#AppName}"; Filename: "{app}\{#AppExe}"; WorkingDir: "{app}"
Name: "{userstartup}\{#AppName}"; Filename: "{app}\{#AppExe}"; WorkingDir: "{app}"; Tasks: autostart
Name: "{userdesktop}\{#AppName}"; Filename: "{app}\{#AppExe}"; WorkingDir: "{app}"; Tasks: desktopicon

[Run]
Filename: "{app}\{#AppExe}"; Description: "Launch {#AppName}"; Flags: nowait postinstall skipifsilent

[UninstallDelete]
Type: filesandordirs; Name: "{app}\wv2"
Type: filesandordirs; Name: "{app}\cache"
Type: files; Name: "{app}\window.json"

; Remove the shortcuts that older installs created under the previous name,
; so an upgrade does not leave a second autostart entry or a stale Start menu folder.
