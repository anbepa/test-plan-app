import { HttpClient } from '@angular/common/http';
import { createEnvironmentInjector, EnvironmentInjector } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { QaAgentService } from '@core/ai/qa-agent/qa-agent.service';
import { provideFakePorts } from '../../../testing/fake-ports';
import { QA_AGENT_ROUTES } from './qa-agent.routes';

describe('QA_AGENT_ROUTES', () => {
  it('la ruta trae todo lo que necesita el Agente de QA', () => {
    TestBed.configureTestingModule({ providers: [provideFakePorts(), { provide: HttpClient, useValue: {} }] });
    const injector = createEnvironmentInjector(QA_AGENT_ROUTES[0].providers ?? [], TestBed.inject(EnvironmentInjector));

    expect(injector.get(QaAgentService)).toBeInstanceOf(QaAgentService);
    expect(TestBed.inject(EnvironmentInjector).get(QaAgentService, null)).toBeNull();
  });
});
