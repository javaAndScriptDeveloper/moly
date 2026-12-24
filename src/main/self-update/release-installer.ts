export interface AcceptedRelease {
  version: string
  // Starts the install and quits Moly; after a relaunch the new version opens by itself.
  install(relaunch: boolean): Promise<void>
}

export interface ReleaseInstaller {
  // The release the system itself installs after any exit, whatever Moly decides by then.
  readonly takenBySystem: AcceptedRelease | null
  // Resolves once the signature of the downloaded file is accepted.
  accept(version: string, file: string): Promise<AcceptedRelease>
}
