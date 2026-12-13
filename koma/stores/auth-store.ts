import { MiniStore } from './create-store';
import { authService, type AuthState } from '~/services/auth-service';

class AuthStore extends MiniStore {
  state: AuthState = { user: null, provider: authService.provider, loading: true };

  constructor() {
    super();
    const onChange = (state: AuthState) => {
      this.state = state;
      this.emit();
    };
    void authService.init(onChange);
    authService.observeExternalChanges(onChange);
  }

  useAuthState(): AuthState {
    this.useVersion();
    return this.state;
  }
}

export const authStore = new AuthStore();
